//! ubus.rs — 直接发布 ubus 对象 `zen.traffic`（ARCHITECTURE §6 契约）。
//!
//! 无 HTTP、无 TCP 端口、无 shell rpcd 桥（红线）。经 rpcd/uhttpd 通道给 LuCI，
//! 复用 LuCI session 与 ACL（ACL 由 zen-traffic 包 / luci-app 提供）。
//!
//! 方法：getStatus / getDevices / getTotal / getHistory / setHostname /
//!       resetDevice / reloadPrefixes。方向约定 rx=下载、tx=上传。

use std::os::raw::{c_char, c_int};
use std::sync::Mutex;

use zen_ubus_sys as ubus;

use crate::daemon::{parse_mac, Daemon};
use crate::persistence::mac_str;
use crate::state::{local_date, local_month, month_shift, now_epoch};

pub const OBJ_NAME: &str = "zen.traffic";
pub const TICK_MS: c_int = 1000;

pub static SHUTDOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 全局唯一 daemon 实例（uloop 单线程回调模型）
pub static DAEMON: Mutex<Option<Daemon>> = Mutex::new(None);

pub fn with_daemon<R>(f: impl FnOnce(&mut Daemon) -> R) -> Option<R> {
    let mut guard = DAEMON.lock().expect("DAEMON lock");
    guard.as_mut().map(f)
}

// ---------------------------------------------------------------------------
// C 字符串辅助（调用方必须传入含 \0 的字面量）
// ---------------------------------------------------------------------------

const fn cs(s: &'static [u8]) -> *const c_char {
    s.as_ptr().cast()
}

// ---------------------------------------------------------------------------
// ubus 方法表
// ---------------------------------------------------------------------------

static METHODS: [ubus::ubus_method; 36] = [
    m(b"getStatus\0", handle_get_status),
    m(b"getDevices\0", handle_get_devices),
    m(b"getTotal\0", handle_get_total),
    m(b"getWanUsage\0", handle_get_wan_usage),
    m(b"getP2pUsage\0", handle_get_p2p_usage),
    m(b"getInternetHistory\0", handle_get_internet_history),
    m(b"getDeviceTimeline\0", handle_get_device_timeline),
    m(b"getAppUsage\0", handle_get_app_usage),
    m(b"getDpiDiagnostics\0", handle_get_dpi_diagnostics),
    m(b"setDpiDiagnostics\0", handle_set_dpi_diagnostics),
    m(b"getDpiRules\0", handle_get_dpi_rules),
    m(b"setDpiRules\0", handle_set_dpi_rules),
    m(b"rollbackDpiRules\0", handle_rollback_dpi_rules),
    m(b"setDpiDns\0", handle_set_dpi_dns),
    m(b"setDpiFeedback\0", handle_set_dpi_feedback),
    m(b"getUnmatchedDomains\0", handle_get_unmatched_domains),
    m(b"getTopDomains\0", handle_get_top_domains),
    m(b"setCustomDpiRules\0", handle_set_custom_dpi_rules),
    m(b"clearUnmatchedDomains\0", handle_clear_unmatched_domains),
    m(b"getAppRealtime\0", handle_get_app_realtime),
    m(b"getNotifications\0", handle_get_notifications),
    m(b"setNotifications\0", handle_set_notifications),
    m(b"testNotification\0", handle_test_notification),
    m(b"getHistory\0", handle_get_history),
    m(b"getRealtimeHistory\0", handle_get_realtime_history),
    m(b"setHostname\0", handle_set_hostname),
    m(b"getDevicePolicy\0", handle_get_device_policy),
    m(b"setDevicePolicy\0", handle_set_device_policy),
    m(b"getP2pPolicy\0", handle_get_p2p_policy),
    m(b"setP2pPolicy\0", handle_set_p2p_policy),
    m(b"getP2pGlobal\0", handle_get_p2p_global),
    m(b"setP2pGlobal\0", handle_set_p2p_global),
    m(b"getP2pDomains\0", handle_get_p2p_domains),
    m(b"setP2pDomains\0", handle_set_p2p_domains),
    m(b"resetDevice\0", handle_reset_device),
    m(b"reloadPrefixes\0", handle_reload_prefixes),
];

const fn m(
    name: &'static [u8],
    handler: unsafe extern "C" fn(
        *mut ubus::ubus_context,
        *mut ubus::ubus_object,
        *mut ubus::ubus_request_data,
        *const c_char,
        *mut ubus::blob_attr,
    ) -> c_int,
) -> ubus::ubus_method {
    ubus::ubus_method {
        name: cs(name),
        handler: Some(handler),
        mask: 0,
        tags: 0,
        policy: std::ptr::null(),
        n_policy: 0,
    }
}

// ---------------------------------------------------------------------------
// reply 辅助
// ---------------------------------------------------------------------------

unsafe fn reply(ctx: *mut ubus::ubus_context, req: *mut ubus::ubus_request_data) -> ubus::blob_buf {
    let _ = (ctx, req);
    let mut b = ubus::blob_buf::new_zeroed();
    ubus::blob_buf_init(&mut b, 0);
    b
}

unsafe fn send(ctx: *mut ubus::ubus_context, req: *mut ubus::ubus_request_data, b: &mut ubus::blob_buf) {
    ubus::ubus_send_reply(ctx, req, b.head);
    ubus::blob_buf_free(b);
}

// ---------------------------------------------------------------------------
// handlers
// ---------------------------------------------------------------------------

unsafe fn send_json(ctx: *mut ubus::ubus_context, req: *mut ubus::ubus_request_data, value: serde_json::Value) -> c_int {
    let mut b = reply(ctx, req);
    add_str(&mut b, b"json\0", &value.to_string());
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

fn policy_enforceable(d: &Daemon) -> bool {
    d.offload.known && !d.offload.hardware_requested && !d.ifaces_meta.is_empty()
}

fn p2p_enforceable(d:&Daemon)->bool {
    policy_enforceable(d) && !d.offload.software
}

unsafe extern "C" fn handle_get_p2p_usage(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    if !dpi_fields(msg).is_empty(){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    match with_daemon(|d| d.timeline.p2p_usage(&d.db, &d.devs, &d.p2p, now_epoch())) {
        Some(Ok(value)) => send_json(ctx, req, value),
        Some(Err(error)) => send_json(ctx, req, serde_json::json!({"ok":false,"error":error})),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_p2p_policy(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=dpi_fields(msg);
    if fields.len()!=1 || fields[0].name!=Some("mac"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(mac)=fields[0].as_str().filter(|m|crate::policy::valid_mac(m)).map(str::to_ascii_lowercase) else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    match with_daemon(|d| {
        d.offload=crate::offload::Status::detect();
        let counts=zen_bpf::p2p::counters(&d.bpf,parse_mac(&mac).unwrap())?;
        let today = d.timeline.today_p2p(&d.db, &mac, now_epoch()).unwrap_or_else(|error| {
            eprintln!("[zen-trafficd] P2P daily history: {error}");
            None
        });
        Ok::<_,String>(serde_json::json!({"ok":true,"policy":d.p2p.get(&mac),"inherited":!d.p2p.has_override(&mac),"global":d.p2p.global(),"enforceable":p2p_enforceable(d),
            "stats":crate::p2p::counters_json(counts),"today_stats":today.map(crate::p2p::counters_json),
            "scope":"udp_ipv4_ipv6_base_headers","endpoint_capacity":16384}))
    }) {
        Some(Ok(value))=>send_json(ctx,req,value),
        Some(Err(error))=>send_json(ctx,req,serde_json::json!({"ok":false,"error":error})),
        None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_set_p2p_policy(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=dpi_fields(msg);
    if fields.len()!=1 || fields[0].name!=Some("json"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(input)=fields[0].as_str() else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    match with_daemon(|d| {
        d.offload=crate::offload::Status::detect();
        let enforceable=p2p_enforceable(d);let bpf=&mut d.bpf;let db=&d.db;
        let policy=d.p2p.apply(input,enforceable,
            |mac,p|zen_bpf::p2p::set_entry(bpf,parse_mac(mac).ok_or("invalid_mac")?,p),
            |json|db.save_setting(crate::p2p::Policies::save_key(),json))?;
        let inherited=serde_json::from_str::<serde_json::Value>(input).ok()
            .and_then(|v|v.get("mac")?.as_str().map(|s|!d.p2p.has_override(&s.to_ascii_lowercase())))
            .unwrap_or(false);
        Ok::<_,String>(serde_json::json!({"ok":true,"policy":policy,"inherited":inherited}))
    }) {
        Some(Ok(value))=>send_json(ctx,req,value),
        Some(Err(error))=>send_json(ctx,req,serde_json::json!({"ok":false,"error":error})),
        None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_p2p_global(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    if !dpi_fields(msg).is_empty(){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    match with_daemon(|d| {
        d.offload=crate::offload::Status::detect();
        serde_json::json!({
            "ok":true,
            "policy":d.p2p.global(),
            "enforceable":p2p_enforceable(d),
            "overrides":d.p2p.overrides(),
            "override_count":d.p2p.overrides().len(),
        })
    }) {
        Some(value)=>send_json(ctx,req,value),
        None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_set_p2p_global(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=dpi_fields(msg);
    if fields.len()!=1 || fields[0].name!=Some("json"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(input)=fields[0].as_str() else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    match with_daemon(|d| {
        d.offload=crate::offload::Status::detect();
        let enforceable=p2p_enforceable(d);let bpf=&mut d.bpf;let db=&d.db;
        let policy=d.p2p.apply_global(input,enforceable,
            |mac,p| match mac {
                None => zen_bpf::p2p::set_global(bpf,p.unwrap_or_default()),
                Some(m) => zen_bpf::p2p::set_entry(bpf,parse_mac(m).ok_or("invalid_mac")?,p),
            },
            |global_json,entries_json|{
                let mut pairs=vec![(crate::p2p::Policies::global_save_key(),global_json.to_owned())];
                if let Some(entries)=entries_json {
                    pairs.push((crate::p2p::Policies::save_key(),entries.to_owned()));
                }
                db.save_settings(&pairs)
            })?;
        Ok::<_,String>(serde_json::json!({"ok":true,"policy":policy,"override_count":d.p2p.overrides().len()}))
    }) {
        Some(Ok(value))=>send_json(ctx,req,value),
        Some(Err(error))=>send_json(ctx,req,serde_json::json!({"ok":false,"error":error})),
        None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_p2p_domains(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    if !dpi_fields(msg).is_empty(){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    match with_daemon(|d|d.domains.summary()) {
        Some(value)=>send_json(ctx,req,value),
        None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_set_p2p_domains(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=dpi_fields(msg);
    if fields.len()!=1 || fields[0].name!=Some("json"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(input)=fields[0].as_str() else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    match with_daemon(|d| {
        let db=&d.db;
        d.domains.set(input,|json|db.save_setting(crate::domains::Domains::save_key(),json))
    }) {
        Some(Ok(domains))=>send_json(ctx,req,serde_json::json!({"ok":true,"domains":domains})),
        Some(Err(error))=>send_json(ctx,req,serde_json::json!({"ok":false,"error":error})),
        None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_device_policy(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    let mac = ubus::parse_msg(msg).into_iter().find(|a| a.name == Some("mac"))
        .and_then(|a| a.as_str().map(str::to_ascii_lowercase));
    let Some(mac) = mac.filter(|mac| crate::policy::valid_mac(mac)) else { return ubus::UBUS_STATUS_INVALID_ARGUMENT };
    match with_daemon(|d| serde_json::json!({"ok":true,"policy":d.policies.get(&mac),"enforceable":policy_enforceable(d)})) {
        Some(value) => send_json(ctx, req, value), None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_set_device_policy(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    let input = ubus::parse_msg(msg).into_iter().find(|a| a.name == Some("json"))
        .and_then(|a| a.as_str().map(str::to_owned));
    let Some(input) = input else { return ubus::UBUS_STATUS_INVALID_ARGUMENT };
    match with_daemon(|d| {
        d.offload = crate::offload::Status::detect();
        let enforceable = policy_enforceable(d);
        let bpf = &mut d.bpf; let db = &d.db;
        d.policies.apply(&input, enforceable,
            |mac, policy| zen_bpf::set_device_policy(bpf, parse_mac(mac).ok_or("invalid_mac")?, policy.runtime()),
            |data| db.save_setting(crate::policy::Policies::save_key(), data))
    }) {
        Some(Ok(policy)) => send_json(ctx, req, serde_json::json!({"ok":true,"policy":policy})),
        Some(Err(error)) => send_json(ctx, req, serde_json::json!({"ok":false,"error":error})),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_internet_history(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    let (mut agg, mut mac, mut include_devices) = ("day".to_owned(), String::new(), false);
    for a in ubus::parse_msg(msg) {
        match a.name {
            Some("agg") => match a.as_str() { Some("day" | "month") => agg = a.as_str().unwrap().into(), _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT },
            Some("mac") => match a.as_str() { Some(s) if s.is_empty() || parse_mac(s).is_some() => mac = s.to_ascii_lowercase(), _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT },
            Some("devices") => include_devices = match a.ty as c_int {
                ubus::BLOBMSG_TYPE_INT8 => a.as_bool() == Some(true),
                ubus::BLOBMSG_TYPE_INT32 => a.as_u32().is_some_and(|n| n != 0),
                _ => false,
            },
            _ => {}
        }
    }
    match with_daemon(|d| d.wan.history_with_devices(&agg, &mac, include_devices)) {
        Some(v) => send_json(ctx, req, v), None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_device_timeline(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    let (mut mac, mut date) = (String::new(), String::new());
    for a in ubus::parse_msg(msg) {
        match a.name {
            Some("mac") => match a.as_str() {
                Some(s) if s.is_empty() || parse_mac(s).is_some() => mac = s.to_ascii_lowercase(),
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            Some("date") => match a.as_str() {
                Some(s) if crate::timeline::day_bounds(s).is_ok() => date = s.to_owned(),
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            // Accept the former daily-query signature, but no longer serve detail queries.
            Some("hour") if a.as_str() != Some("") => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            _ => {}
        }
    }
    if date.is_empty() { return ubus::UBUS_STATUS_INVALID_ARGUMENT; }
    match with_daemon(|d| d.timeline.query(&d.db, &mac, &date, now_epoch())) {
        Some(Ok(value)) => send_json(ctx, req, value),
        Some(Err(_)) => ubus::UBUS_STATUS_INVALID_ARGUMENT,
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_app_usage(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    enum AppUsageScope { Hour(u64), RangeEnd(String) }
    let (mut mac, mut date, mut scope) = (String::new(), String::new(), None);
    for field in ubus::parse_msg(msg) {
        match field.name {
            Some("mac") => match field.as_str() {
                Some(value) if value.is_empty() || parse_mac(value).is_some() => mac = value.to_ascii_lowercase(),
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            Some("date") => match field.as_str() {
                Some(value) if crate::timeline::day_bounds(value).is_ok() => date = value.to_owned(),
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            Some("hour") => match field.as_str() {
                Some(value) if value.is_empty() || value == "all" => scope = Some(AppUsageScope::RangeEnd(String::new())),
                Some(value) => if let Ok(h) = value.parse::<u64>() {
                    scope = Some(AppUsageScope::Hour(h));
                } else if crate::timeline::day_bounds(value).is_ok() {
                    scope = Some(AppUsageScope::RangeEnd(value.to_owned()));
                } else {
                    return ubus::UBUS_STATUS_INVALID_ARGUMENT;
                },
                None => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            _ => {},
        }
    }
    let Some(scope) = scope else { return ubus::UBUS_STATUS_INVALID_ARGUMENT };
    if date.is_empty() { return ubus::UBUS_STATUS_INVALID_ARGUMENT; }
    match with_daemon(|d| {
        let now = now_epoch();
        let (mut value, dev_bytes, pending, provisional, device) = match scope {
            AppUsageScope::Hour(hour) => {
                let value = d.app_usage.query(&d.db, &mac, &date, hour, now)?;
                let device = d.timeline.query(&d.db, &mac, &date, now)?["samples"].as_array()
                    .and_then(|samples| samples.iter().find(|sample| sample["time"].as_u64() == Some(hour))).cloned()
                    .unwrap_or_else(|| serde_json::json!({"download":0,"upload":0}));
                let download = device["download"].as_u64().unwrap_or(0);
                let upload = device["upload"].as_u64().unwrap_or(0);
                let (pending, provisional) = d.app_engine.pending_usage(&mac, hour);
                (value, crate::wan::Bytes { download, upload }, pending, provisional, device)
            }
            AppUsageScope::RangeEnd(end_arg) => {
                let end_date = if end_arg.is_empty() { date.clone() } else { end_arg };
                let (start, _) = crate::timeline::day_bounds(&date)?;
                let (_, end) = crate::timeline::day_bounds(&end_date)?;
                let value = d.app_usage.query_range(&d.db, &mac, &date, &end_date, now)?;
                let mut dev_bytes = d.db.device_timeline_total(&mac, start, end)?;
                for ((time, device), bytes) in &d.timeline.hours {
                    if *time >= start && *time < end && *time >= d.timeline.hour_floor && (mac.is_empty() || device == &mac) {
                        dev_bytes.download = dev_bytes.download.saturating_add(bytes.download);
                        dev_bytes.upload = dev_bytes.upload.saturating_add(bytes.upload);
                    }
                }
                let (pending, provisional) = d.app_engine.pending_usage_range(&mac, start, end);
                let device = serde_json::json!({"download": dev_bytes.download, "upload": dev_bytes.upload});
                (value, dev_bytes, pending, provisional, device)
            }
        };
        if pending != crate::wan::Bytes::default() { value["available"] = serde_json::json!(true); }
        crate::app_usage::breakdown(&mut value, dev_bytes, pending, provisional);
        value["device"] = device;
        value["recognition"] = d.app_engine.status();
        value["hardware_offload"] = serde_json::json!(d.offload.hardware_requested || !d.offload.known);
        value["schema"] = serde_json::json!(2);
        Ok::<_, String>(value)
    }) {
        Some(Ok(value)) => send_json(ctx, req, value),
        Some(Err(_)) => ubus::UBUS_STATUS_INVALID_ARGUMENT,
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_dpi_diagnostics(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr) -> c_int {
    let (mut mac,mut limit)=(None,64usize);
    for field in dpi_fields(msg) {
        match field.name {
            Some("mac")=>match field.as_str() {
                Some(value) if parse_mac(value).is_some()=>mac=Some(value.to_ascii_lowercase()),
                _=>return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            Some("limit")=>match field.as_u32() {
                Some(n) if n<=100=>limit=n as usize,_=>return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            _=>return ubus::UBUS_STATUS_INVALID_ARGUMENT,
        }
    }
    match with_daemon(|d| {
        let mut value=d.app_engine.diagnostics(mac.as_deref(),limit,crate::state::now_mono_ms());
        value["capture"]=serde_json::json!({"interfaces":d.ifaces_meta.iter().map(|iface|&iface.name).collect::<Vec<_>>(),
            "hardware_offload_requested":d.offload.hardware_requested,"hardware_offload_active":d.offload.hardware_active,
            "offload_known":d.offload.known});
        value
    }) {Some(value)=>send_json(ctx,req,value),None=>ubus::UBUS_STATUS_NOT_SUPPORTED}
}

// rpcd injects authenticated session metadata; business fields stay strict.
unsafe fn dpi_fields<'a>(msg:*mut ubus::blob_attr)->Vec<ubus::AttrRef<'a>> {
    ubus::parse_msg(msg).into_iter().filter(|field|field.name!=Some("ubus_rpc_session")).collect()
}

unsafe extern "C" fn handle_set_dpi_diagnostics(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,
    req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr) -> c_int {
    let fields=dpi_fields(msg);
    if fields.len()!=1 || fields[0].name!=Some("seconds") {return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(seconds)=fields[0].as_u32().filter(|n|*n<=300) else {return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    match with_daemon(|d|d.app_engine.set_diagnostics(u64::from(seconds),crate::state::now_mono_ms())) {
        Some(Ok(()))=>send_json(ctx,req,serde_json::json!({"ok":true,"seconds":seconds,"persisted":false})),
        Some(Err(()))=>ubus::UBUS_STATUS_INVALID_ARGUMENT,None=>ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_dpi_rules(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,req:*mut ubus::ubus_request_data,_method:*const c_char,_msg:*mut ubus::blob_attr)->c_int {
    match with_daemon(|d| {
        let mut rules:Vec<_>=d.app_engine.rules.set.rules().cloned().collect();rules.sort_by(|a,b|a.domain.cmp(&b.domain).then(a.mode.cmp(&b.mode)));
        let feedback=d.db.setting("dpi_feedback").ok().flatten().and_then(|data|serde_json::from_str::<serde_json::Value>(&data).ok()).unwrap_or_else(||serde_json::json!([]));
        let hits:Vec<_>=d.app_engine.rule_hits();
        serde_json::json!({"version":d.app_engine.rules.set.package.version,"package":d.app_engine.rules.set.package,
            "rules":rules,"rule_hits":hits,"dns_enabled":d.app_engine.dns_active,"error":d.app_engine.rules.error,"feedback":feedback,
            "applications":crate::app_catalog::APPS.iter().map(|a|serde_json::json!({"id":a.id,"key":a.key,"name":a.name,"category":a.category,"service":a.slug})).collect::<Vec<_>>()})
    }) {Some(value)=>send_json(ctx,req,value),None=>ubus::UBUS_STATUS_NOT_SUPPORTED}
}
unsafe fn mutation_reply(ctx:*mut ubus::ubus_context,req:*mut ubus::ubus_request_data,result:Option<Result<(),String>>)->c_int {
    match result {Some(Ok(()))=>send_json(ctx,req,serde_json::json!({"ok":true})),Some(Err(error))=>send_json(ctx,req,serde_json::json!({"ok":false,"error":error})),None=>ubus::UBUS_STATUS_NOT_SUPPORTED}
}
unsafe extern "C" fn handle_set_dpi_rules(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=dpi_fields(msg);if fields.len()!=1||fields[0].name!=Some("json"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(data)=fields[0].as_str() else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    mutation_reply(ctx,req,with_daemon(|d|d.app_engine.update_rules(data)))
}
unsafe extern "C" fn handle_rollback_dpi_rules(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    if !dpi_fields(msg).is_empty(){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    mutation_reply(ctx,req,with_daemon(|d|d.app_engine.rollback_rules()))
}
unsafe extern "C" fn handle_set_dpi_dns(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=dpi_fields(msg);if fields.len()!=1||fields[0].name!=Some("enabled"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let enabled=fields[0].as_u32().or_else(||fields[0].as_bool().map(u32::from));
    let Some(enabled)=enabled.filter(|n|*n<=1).map(|n|n==1) else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    mutation_reply(ctx,req,with_daemon(|d| {
        let old=d.app_engine.dns_active;d.app_engine.set_dns(&mut d.bpf,enabled)?;
        if let Err(error)=d.db.save_setting("dpi_dns_enabled",if enabled {"1"}else{"0"}) {let _=d.app_engine.set_dns(&mut d.bpf,old);return Err(error);}
        Ok(())
    }))
}
unsafe extern "C" fn handle_set_dpi_feedback(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    #[derive(serde::Deserialize)] #[serde(deny_unknown_fields)] struct Input {rule_id:String,expected:String}
    let fields=dpi_fields(msg);if fields.len()!=1||fields[0].name!=Some("json"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(data)=fields[0].as_str().filter(|s|s.len()<=1024) else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    let Ok(input)=serde_json::from_str::<Input>(data) else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    mutation_reply(ctx,req,with_daemon(|d| {
        if !d.app_engine.rules.set.rules().any(|r|r.id()==input.rule_id)||(input.expected!="unidentified"&&crate::app_catalog::by_key(&input.expected).is_none()){return Err("invalid_feedback".into());}
        let mut rows=d.db.setting("dpi_feedback")?.and_then(|data|serde_json::from_str::<Vec<serde_json::Value>>(&data).ok()).unwrap_or_default();
        rows.push(serde_json::json!({"rule_id":input.rule_id,"expected":input.expected,"version":d.app_engine.rules.set.package.version,"time":now_epoch()}));
        if rows.len()>200 {rows.drain(..rows.len()-200);}
        d.db.save_setting("dpi_feedback",&serde_json::to_string(&rows).map_err(|_|"feedback_encoding_failed")?)
    }))
}
unsafe extern "C" fn handle_get_unmatched_domains(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let (mut mac, mut limit) = (None, 50usize);
    for field in dpi_fields(msg) {
        match field.name {
            Some("mac") => match field.as_str() {
                Some(value) if value.is_empty() || parse_mac(value).is_some() => {
                    mac = Some(value.to_ascii_lowercase());
                }
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            Some("limit") => match field.as_u32() {
                Some(n) if (1..=200).contains(&n) => limit = n as usize,
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
        }
    }
    match with_daemon(|d| d.app_engine.unmatched_domains(mac.as_deref(), limit)) {
        Some(value) => send_json(ctx, req, value),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_top_domains(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let (mut mac, mut limit) = (None, 50usize);
    for field in dpi_fields(msg) {
        match field.name {
            Some("mac") => match field.as_str() {
                Some(value) if value.is_empty() || parse_mac(value).is_some() => {
                    mac = Some(value.to_ascii_lowercase());
                }
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            Some("limit") => match field.as_u32() {
                Some(n) if (1..=200).contains(&n) => limit = n as usize,
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
        }
    }
    match with_daemon(|d| d.app_engine.top_domains(mac.as_deref(), limit)) {
        Some(value) => send_json(ctx, req, value),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_set_custom_dpi_rules(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let fields = dpi_fields(msg);
    if fields.len() != 1 || fields[0].name != Some("json") {
        return ubus::UBUS_STATUS_INVALID_ARGUMENT;
    }
    let Some(data) = fields[0].as_str() else {
        return ubus::UBUS_STATUS_INVALID_ARGUMENT;
    };
    match with_daemon(|d| d.app_engine.apply_custom_rules(data, now_epoch())) {
        Some(Ok((saved, reclassified))) => send_json(
            ctx,
            req,
            serde_json::json!({
                "ok": true,
                "custom_rules": saved,
                "reclassified_flows": reclassified,
            }),
        ),
        Some(Err(error)) => send_json(ctx, req, serde_json::json!({"ok": false, "error": error})),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_clear_unmatched_domains(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let mut mac = None;
    for field in dpi_fields(msg) {
        match field.name {
            Some("mac") => match field.as_str() {
                Some(value) if value.is_empty() || parse_mac(value).is_some() => {
                    mac = Some(value.to_ascii_lowercase());
                }
                _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
            },
            _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT,
        }
    }
    match with_daemon(|d| d.app_engine.clear_unmatched(mac.as_deref())) {
        Some(()) => send_json(ctx, req, serde_json::json!({"ok": true})),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_get_app_realtime(ctx:*mut ubus::ubus_context,_obj:*mut ubus::ubus_object,req:*mut ubus::ubus_request_data,_method:*const c_char,msg:*mut ubus::blob_attr)->c_int {
    let fields=ubus::parse_msg(msg);if fields.len()!=1||fields[0].name!=Some("mac"){return ubus::UBUS_STATUS_INVALID_ARGUMENT;}
    let Some(mac)=fields[0].as_str().filter(|s|s.is_empty()||parse_mac(s).is_some()).map(str::to_ascii_lowercase) else{return ubus::UBUS_STATUS_INVALID_ARGUMENT;};
    match with_daemon(|d|d.app_engine.realtime(&mac,crate::state::now_mono_ms())) {Some(value)=>send_json(ctx,req,value),None=>ubus::UBUS_STATUS_NOT_SUPPORTED}
}

unsafe extern "C" fn handle_get_notifications(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, _msg: *mut ubus::blob_attr) -> c_int {
    match with_daemon(|d| d.notifications.public(&d.wan)) {
        Some(v) => send_json(ctx, req, v), None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_set_notifications(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    let input = ubus::parse_msg(msg).into_iter().find(|a| a.name == Some("json")).and_then(|a| a.as_str().map(str::to_owned));
    let Some(input) = input else { return ubus::UBUS_STATUS_INVALID_ARGUMENT; };
    match with_daemon(|d| d.notifications.configure(&d.db, &input)) {
        Some(Ok(())) => send_json(ctx, req, serde_json::json!({"ok":true})),
        // Errors are fixed strings; never return request text, URLs or secrets.
        Some(Err(e)) => send_json(ctx, req, serde_json::json!({"ok":false,"error":e})),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

unsafe extern "C" fn handle_test_notification(ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr) -> c_int {
    let channel = ubus::parse_msg(msg).into_iter().find(|a| a.name == Some("channel")).and_then(|a| a.as_str().map(str::to_owned));
    let Some(channel) = channel else { return ubus::UBUS_STATUS_INVALID_ARGUMENT; };
    match with_daemon(|d| d.notifications.test(&d.db, &channel, now_epoch(), crate::state::now_mono_ms())) {
        Some(Ok(())) => send_json(ctx, req, serde_json::json!({"ok":true})),
        Some(Err(e)) => send_json(ctx, req, serde_json::json!({"ok":false,"error":e})),
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

/// getStatus → { backend, offload, since, version, interval_ms, devices, synced }
unsafe extern "C" fn handle_get_status(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    _msg: *mut ubus::blob_attr,
) -> c_int {
    let mut b = reply(ctx, req);
    ubus::blobmsg_add_string(&mut b, cs(b"backend\0"), c"ebpf".as_ptr().cast());
    ubus::blobmsg_add_u64(&mut b, cs(b"since\0"), now_epoch());
    blobmsg_add_bool(&mut b, cs(b"device_wan_rates\0"), true);
    blobmsg_add_bool(&mut b, cs(b"wan_daily\0"), true);
    blobmsg_add_bool(&mut b, cs(b"device_timeline\0"), true);
    blobmsg_add_bool(&mut b, cs(b"app_usage\0"), true);
    blobmsg_add_bool(&mut b, cs(b"top_domains\0"), true);
    blobmsg_add_bool(&mut b, cs(b"dpi_diagnostics\0"), true);
    blobmsg_add_bool(&mut b, cs(b"dpi_rules\0"), true);
    blobmsg_add_bool(&mut b, cs(b"dpi_custom_rules\0"), true);
    blobmsg_add_bool(&mut b, cs(b"app_realtime\0"), true);
    blobmsg_add_bool(&mut b, cs(b"p2p_control\0"), true);
    blobmsg_add_bool(&mut b, cs(b"p2p_global\0"), true);
    blobmsg_add_bool(&mut b, cs(b"p2p_usage\0"), true);
    add_str(&mut b, b"timeline_today\0", &local_date(now_epoch()));
    blobmsg_add_bool(&mut b, cs(b"notifications\0"), true);
    ubus::blobmsg_add_string(
        &mut b,
        cs(b"version\0"),
        concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr() as *const c_char,
    );
    with_daemon(|d| {
        ubus::blobmsg_add_string(&mut b, cs(b"offload\0"), d.offload.mode().as_ptr());
        blobmsg_add_bool(&mut b, cs(b"hardware_offload_requested\0"), d.offload.hardware_requested);
        blobmsg_add_bool(&mut b, cs(b"hardware_offload_active\0"), d.offload.hardware_active);
        let interfaces = d.ifaces_meta.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(",");
        ubus::blobmsg_add_string(&mut b, cs(b"capture_interfaces\0"), cstr_of(&interfaces).as_ptr());
        ubus::blobmsg_add_u32(&mut b, cs(b"interval_ms\0"), d.cfg.interval_ms as u32);
        ubus::blobmsg_add_u32(&mut b, cs(b"devices\0"), d.devs.len() as u32);
    });
    blobmsg_add_bool(&mut b, cs(b"synced\0"), crate::state::time_synced(now_epoch()));
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

/// getDevices → { t, dev: [ {mac, ip4, ip6, host, conn, band, online, last,
///   rx_r, tx_r, rx_today, tx_today, rx_month, tx_month, rx_total, tx_total} ] }
unsafe extern "C" fn handle_get_devices(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    _msg: *mut ubus::blob_attr,
) -> c_int {
    let mut b = reply(ctx, req);
    ubus::blobmsg_add_u64(&mut b, cs(b"t\0"), crate::state::now_epoch_ms());

    {
        let mut guard = DAEMON.lock().expect("DAEMON lock");
        if let Some(d) = guard.as_mut() {
            let arr = ubus::blobmsg_open_array(&mut b, cs(b"dev\0"));
            // 按 last_active 降序输出；Top-N 排序/展开由前端完成
            let mut list: Vec<&crate::state::DevState> = d.devs.values().collect();
            list.sort_by(|a, z| z.last_active.cmp(&a.last_active));
            for s in list {
                // 休眠设备（>7 天）不输出（DB 保留，属性/累计不丢）
                if s.is_dormant(now_epoch(), crate::state::DORMANT_DAYS) {
                    continue;
                }
                let mac = mac_str(&s.mac.b);
                let t = ubus::blobmsg_open_table(&mut b, std::ptr::null());
                add_str(&mut b, b"mac\0", &mac);
                add_opt_str(&mut b, b"ip4\0", &s.ip4);
                add_opt_str(&mut b, b"ip6\0", &s.ip6);
                add_opt_str(&mut b, b"host\0", &s.host);
                let hint = d.app_engine.device_hint(&s.mac.b).map(str::to_owned);
                add_opt_str(&mut b, b"hint\0", &hint);
                add_str(&mut b, b"conn\0", &s.conn.as_str().to_string());
                add_opt_str(&mut b, b"band\0", &s.band);
                blobmsg_add_bool(&mut b, cs(b"online\0"), s.online);
                ubus::blobmsg_add_u64(&mut b, cs(b"last\0"), s.last_active);
                ubus::blobmsg_add_u64(&mut b, cs(b"rx_r\0"), s.rx_r());
                ubus::blobmsg_add_u64(&mut b, cs(b"tx_r\0"), s.tx_r());
                ubus::blobmsg_add_u64(&mut b, cs(b"wan_rx_r\0"), s.wan_rx_r);
                ubus::blobmsg_add_u64(&mut b, cs(b"wan_tx_r\0"), s.wan_tx_r);
                ubus::blobmsg_add_u64(&mut b, cs(b"lan_rx_r\0"), s.lan_rx_r);
                ubus::blobmsg_add_u64(&mut b, cs(b"lan_tx_r\0"), s.lan_tx_r);
                ubus::blobmsg_add_u64(&mut b, cs(b"rx_today\0"), s.rx_today);
                ubus::blobmsg_add_u64(&mut b, cs(b"tx_today\0"), s.tx_today);
                ubus::blobmsg_add_u64(&mut b, cs(b"rx_month\0"), s.rx_month);
                ubus::blobmsg_add_u64(&mut b, cs(b"tx_month\0"), s.tx_month);
                ubus::blobmsg_add_u64(&mut b, cs(b"rx_total\0"), s.rx_total);
                ubus::blobmsg_add_u64(&mut b, cs(b"tx_total\0"), s.tx_total);
                ubus::blobmsg_close_table(&mut b, t);
            }
            ubus::blobmsg_close_array(&mut b, arr);
        }
    }
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

/// Internet-only usage since the persisted collection window began.
unsafe extern "C" fn handle_get_wan_usage(
    ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, _msg: *mut ubus::blob_attr,
) -> c_int {
    let mut b = reply(ctx, req);
    with_daemon(|d| {
        let attributed = d.wan.attributed();
        let interface = d.wan.interface;
        for (name, value) in [
            (b"since\0".as_slice(), d.wan.since),
            (b"interface_download\0", interface.download),
            (b"interface_upload\0", interface.upload),
            (b"attributed_download\0", attributed.download),
            (b"attributed_upload\0", attributed.upload),
            (b"unassigned_download\0", interface.download.saturating_sub(attributed.download)),
            (b"unassigned_upload\0", interface.upload.saturating_sub(attributed.upload)),
            (b"excess_download\0", attributed.download.saturating_sub(interface.download)),
            (b"excess_upload\0", attributed.upload.saturating_sub(interface.upload)),
        ] { ubus::blobmsg_add_u64(&mut b, cs(name), value); }
        let arr = ubus::blobmsg_open_array(&mut b, cs(b"dev\0"));
        let mut rows: Vec<_> = d.wan.devices.iter().collect();
        rows.sort_by_key(|(mac, _)| mac.b);
        for (mac, bytes) in rows {
            if bytes.download == 0 && bytes.upload == 0 { continue; }
            let row = ubus::blobmsg_open_table(&mut b, std::ptr::null());
            add_str(&mut b, b"mac\0", &mac_str(&mac.b));
            if let Some(device) = d.devs.get(mac) { add_opt_str(&mut b, b"host\0", &device.host); }
            ubus::blobmsg_add_u64(&mut b, cs(b"download\0"), bytes.download);
            ubus::blobmsg_add_u64(&mut b, cs(b"upload\0"), bytes.upload);
            ubus::blobmsg_close_table(&mut b, row);
        }
        ubus::blobmsg_close_array(&mut b, arr);
        if let Some(periods) = d.wan.periods() {
            add_str(&mut b, b"today\0", &periods.today);
            let periods_tbl = ubus::blobmsg_open_table(&mut b, cs(b"periods\0"));
            for (name, summary) in [
                (b"day\0".as_slice(), &periods.day),
                (b"week\0".as_slice(), &periods.week),
                (b"month\0".as_slice(), &periods.month),
            ] {
                let tbl = ubus::blobmsg_open_table(&mut b, cs(name));
                ubus::blobmsg_add_u64(&mut b, cs(b"since\0"), periods.since);
                ubus::blobmsg_add_u64(&mut b, cs(b"interface_download\0"), summary.interface.download);
                ubus::blobmsg_add_u64(&mut b, cs(b"interface_upload\0"), summary.interface.upload);
                let p_arr = ubus::blobmsg_open_array(&mut b, cs(b"dev\0"));
                for (mac, bytes) in &summary.devices {
                    let row = ubus::blobmsg_open_table(&mut b, std::ptr::null());
                    add_str(&mut b, b"mac\0", mac);
                    if let Some(key) = parse_mac(mac) {
                        if let Some(device) = d.devs.get(&key) {
                            add_opt_str(&mut b, b"host\0", &device.host);
                        }
                    }
                    ubus::blobmsg_add_u64(&mut b, cs(b"download\0"), bytes.download);
                    ubus::blobmsg_add_u64(&mut b, cs(b"upload\0"), bytes.upload);
                    ubus::blobmsg_close_table(&mut b, row);
                }
                ubus::blobmsg_close_array(&mut b, p_arr);
                ubus::blobmsg_close_table(&mut b, tbl);
            }
            ubus::blobmsg_close_table(&mut b, periods_tbl);
        }
    });
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

/// getTotal → { rx_r, tx_r, rx_today, tx_today, rx_month, tx_month, rx_total, tx_total }
unsafe extern "C" fn handle_get_total(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    _msg: *mut ubus::blob_attr,
) -> c_int {
    let mut b = reply(ctx, req);

    // 实时速率：netlink 上游接口差分；用量：与设备 API 相同的 RAM 当前值。
    // SQLite 仍批量落盘，读取汇总不应额外等待 checkpoint 或触发写入。
    let stats = with_daemon(|d| {
        let [rt, tt, rm, tm, lr, lt] = crate::state::usage_totals(d.devs.values());
        (d.rx_r, d.tx_r, rt, tt, rm, tm, lr, lt)
    })
    .unwrap_or((0, 0, 0, 0, 0, 0, 0, 0));
    let (rx_r, tx_r, rx_today, tx_today, rx_month, tx_month, rx_total, tx_total) = stats;

    ubus::blobmsg_add_u64(&mut b, cs(b"rx_r\0"), rx_r);
    ubus::blobmsg_add_u64(&mut b, cs(b"tx_r\0"), tx_r);
    ubus::blobmsg_add_u64(&mut b, cs(b"rx_today\0"), rx_today);
    ubus::blobmsg_add_u64(&mut b, cs(b"tx_today\0"), tx_today);
    ubus::blobmsg_add_u64(&mut b, cs(b"rx_month\0"), rx_month);
    ubus::blobmsg_add_u64(&mut b, cs(b"tx_month\0"), tx_month);
    ubus::blobmsg_add_u64(&mut b, cs(b"rx_total\0"), rx_total);
    ubus::blobmsg_add_u64(&mut b, cs(b"tx_total\0"), tx_total);
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

/// getHistory {mac?, agg?("day"|"month"), start_ms?, end_ms?}
/// → { agg, days: [{date, download, upload}] } / { agg, months: [{month, download, upload}] }
unsafe extern "C" fn handle_get_history(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let mut agg = String::from("day");
    let mut mac: Option<String> = None;
    let mut start_ms: Option<u64> = None;
    let mut end_ms: Option<u64> = None;

    for a in ubus::parse_msg(msg) {
        match a.name {
            Some("agg") => {
                if let Some(s) = a.as_str() {
                    agg = s.to_string();
                }
            }
            Some("mac") => mac = a.as_str().filter(|s| !s.is_empty()).map(|s| s.to_string()),
            Some("start_ms") => start_ms = a.as_u64(),
            Some("end_ms") => end_ms = a.as_u64(),
            _ => {}
        }
    }

    let now = now_epoch();
    let result: Result<(String, Vec<(String, i64, i64)>), String> = with_daemon(|d| {
        if agg == "month" {
            let end = end_ms
                .map(|ms| local_month(ms / 1000))
                .unwrap_or_else(|| local_month(now));
            let start = start_ms
                .map(|ms| local_month(ms / 1000))
                .unwrap_or_else(|| month_shift(&end, 11));
            let rows = if let Some(m) = &mac {
                d.db.history_months(Some(m.as_str()), &start, &end)?
            } else {
                d.db.history_months(None, &start, &end)?
            };
            Ok((start, rows))
        } else {
            let end = end_ms
                .map(|ms| local_date(ms / 1000))
                .unwrap_or_else(|| local_date(now));
            let start = start_ms
                .map(|ms| local_date(ms / 1000))
                .unwrap_or_else(|| month_shift_date(&end, 89));
            let rows = if let Some(m) = &mac {
                d.db.history_days(Some(m.as_str()), &start, &end)?
            } else {
                d.db.history_days(None, &start, &end)?
            };
            Ok((start, rows))
        }
    })
    .unwrap_or(Ok((String::new(), Vec::new())));

    match result {
        Ok((start, rows)) => {
            let mut b = reply(ctx, req);
            ubus::blobmsg_add_string(
                &mut b,
                cs(b"agg\0"),
                { if agg == "month" { &b"month\0"[..] } else { &b"day\0"[..] } }.as_ptr() as *const c_char,
            );
            ubus::blobmsg_add_string(
                &mut b,
                cs(b"start\0"),
                cstr_of(&start).as_ptr(),
            );
            let arr = ubus::blobmsg_open_array(
                &mut b,
                if agg == "month" { cs(b"months\0") } else { cs(b"days\0") },
            );
            for (k, dl, ul) in rows {
                let t = ubus::blobmsg_open_table(&mut b, std::ptr::null());
                add_str(
                    &mut b,
                    if agg == "month" { b"month\0" } else { b"date\0" },
                    &k,
                );
                ubus::blobmsg_add_u64(&mut b, cs(b"download\0"), dl.max(0) as u64);
                ubus::blobmsg_add_u64(&mut b, cs(b"upload\0"), ul.max(0) as u64);
                ubus::blobmsg_close_table(&mut b, t);
            }
            ubus::blobmsg_close_array(&mut b, arr);
            send(ctx, req, &mut b);
            ubus::UBUS_STATUS_OK
        }
        Err(e) => {
            eprintln!("[zen-trafficd] getHistory: {e}");
            ubus::UBUS_STATUS_INVALID_ARGUMENT
        }
    }
}

/// getRealtimeHistory {iface?, start?, end?, limit?}; timestamps are Unix seconds.
unsafe extern "C" fn handle_get_realtime_history(
    ctx: *mut ubus::ubus_context, _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data, _method: *const c_char, msg: *mut ubus::blob_attr,
) -> c_int {
    let now = now_epoch();
    let (mut start, mut end, mut limit) = (now.saturating_sub(300), now, 600usize);
    let mut interface = None;
    for a in ubus::parse_msg(msg) {
        let number = a.as_u64().or_else(|| a.as_u32().map(u64::from));
        match a.name {
            Some("iface") => interface = a.as_str().map(str::to_string),
            Some("start") => match number { Some(n) => start = n, None => return ubus::UBUS_STATUS_INVALID_ARGUMENT },
            Some("end") => match number { Some(n) => end = n, None => return ubus::UBUS_STATUS_INVALID_ARGUMENT },
            Some("limit") => match number { Some(n) if n <= 1200 => limit = n as usize, _ => return ubus::UBUS_STATUS_INVALID_ARGUMENT },
            _ => {}
        }
    }
    let result = with_daemon(|d| d.realtime.query(&d.db, interface.as_deref(), start, end, limit, now));
    let query = match result {
        Some(Ok(query)) => query,
        Some(Err(e)) => {
            eprintln!("[zen-trafficd] getRealtimeHistory: {e}");
            return ubus::UBUS_STATUS_INVALID_ARGUMENT;
        }
        None => return ubus::UBUS_STATUS_NOT_SUPPORTED,
    };
    let mut b = reply(ctx, req);
    add_str(&mut b, b"interface\0", &query.interface);
    ubus::blobmsg_add_u64(&mut b, cs(b"start\0"), query.start);
    ubus::blobmsg_add_u64(&mut b, cs(b"end\0"), query.end);
    ubus::blobmsg_add_u32(&mut b, cs(b"step\0"), query.step as u32);
    ubus::blobmsg_add_u32(&mut b, cs(b"retention_days\0"), 7);
    ubus::blobmsg_add_u32(&mut b, cs(b"sample_seconds\0"), 5);
    let interfaces = ubus::blobmsg_open_array(&mut b, cs(b"interfaces\0"));
    for name in &query.interfaces { add_str(&mut b, b"\0", name); }
    ubus::blobmsg_close_array(&mut b, interfaces);
    let rows = ubus::blobmsg_open_array(&mut b, cs(b"samples\0"));
    for sample in query.samples {
        let row = ubus::blobmsg_open_table(&mut b, std::ptr::null());
        ubus::blobmsg_add_u64(&mut b, cs(b"time\0"), sample.time);
        ubus::blobmsg_add_u64(&mut b, cs(b"download\0"), sample.download);
        ubus::blobmsg_add_u64(&mut b, cs(b"upload\0"), sample.upload);
        ubus::blobmsg_close_table(&mut b, row);
    }
    ubus::blobmsg_close_array(&mut b, rows);
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

fn month_shift_date(date: &str, minus_days: u32) -> String {
    crate::state::date_shift(date, minus_days)
}

/// setHostname {mac, host} → { ok }
unsafe extern "C" fn handle_set_hostname(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let (mac, host) = {
        let mut mac: Option<String> = None;
        let mut host: Option<String> = None;
        for a in ubus::parse_msg(msg) {
            match a.name {
                Some("mac") => mac = a.as_str().map(|s| s.to_string()),
                Some("host") => host = a.as_str().map(|s| s.to_string()),
                _ => {}
            }
        }
        (mac, host)
    };
    let (Some(mac), Some(host)) = (mac, host) else {
        return ubus::UBUS_STATUS_INVALID_ARGUMENT;
    };
    let mac_l = mac.to_ascii_lowercase();
    if parse_mac(&mac_l).is_none() || host.is_empty() || host.len() > 64 {
        return ubus::UBUS_STATUS_INVALID_ARGUMENT;
    }

    match with_daemon(|d| -> Result<(), String> {
        d.db.set_hostname(&mac_l, &host)?;
        if let Some(m) = parse_mac(&mac_l) {
            if let Some(s) = d.devs.get_mut(&m) {
                s.host = Some(host.clone());
                s.host_src = crate::state::HostSrc::User;
            }
        }
        Ok(())
    }) {
        Some(Ok(())) => {
            let mut b = reply(ctx, req);
            blobmsg_add_bool(&mut b, cs(b"ok\0"), true);
            send(ctx, req, &mut b);
            ubus::UBUS_STATUS_OK
        }
        Some(Err(e)) => {
            eprintln!("[zen-trafficd] setHostname: {e}");
            ubus::UBUS_STATUS_UNKNOWN_ERROR
        }
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

/// resetDevice {mac} → { ok }
unsafe extern "C" fn handle_reset_device(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    msg: *mut ubus::blob_attr,
) -> c_int {
    let mac = {
        let mut mac: Option<String> = None;
        for a in ubus::parse_msg(msg) {
            if a.name == Some("mac") {
                mac = a.as_str().map(|s| s.to_string());
            }
        }
        mac
    };
    let Some(mac) = mac else {
        return ubus::UBUS_STATUS_INVALID_ARGUMENT;
    };
    let mac_l = mac.to_ascii_lowercase();
    let Some(m) = parse_mac(&mac_l) else {
        return ubus::UBUS_STATUS_INVALID_ARGUMENT;
    };

    match with_daemon(|d| -> Result<(), String> {
        let counters = d.bpf.map("p2p_stats").map(|_| zen_bpf::p2p::counters(&d.bpf, m)).transpose()?;
        d.db.reset_device(&mac_l)?;
        if let Some(counters) = counters.filter(|counts| *counts != Default::default()) {
            // Move the baseline forward so the surviving kernel counters are not replayed.
            d.timeline.sample_p2p(None, mac_l.clone(), counters, false);
        }
        d.pending_periods.remove_device(&mac_l);
        d.timeline.remove_device(&mac_l);
        d.app_usage.remove_device(&mac_l);
        d.app_engine.remove_device(&mut d.bpf, &mac_l);
        d.wan.remove_device(m);
        if let Some(s) = d.devs.get_mut(&m) {
            s.rx_today = 0;
            s.tx_today = 0;
            s.rx_month = 0;
            s.tx_month = 0;
            s.rx_total = 0;
            s.tx_total = 0;
        }
        zen_bpf_zero_device(&mut d.bpf, &m);
        Ok(())
    }) {
        Some(Ok(())) => {
            let mut b = reply(ctx, req);
            blobmsg_add_bool(&mut b, cs(b"ok\0"), true);
            send(ctx, req, &mut b);
            ubus::UBUS_STATUS_OK
        }
        Some(Err(e)) => {
            eprintln!("[zen-trafficd] resetDevice: {e}");
            ubus::UBUS_STATUS_UNKNOWN_ERROR
        }
        None => ubus::UBUS_STATUS_NOT_SUPPORTED,
    }
}

/// BPF map 单设备计数清零（aya HashMap 语义：不存在则忽略）
fn zen_bpf_zero_device(bpf: &mut aya::Ebpf, mac: &zen_bpf::MacKey) {
    use zen_bpf::DevStats;
    let Some(map) = bpf.map_mut("devices") else { return };
    if let Ok(mut devs) = aya::maps::HashMap::<_, zen_bpf::MacKey, DevStats>::try_from(map) {
        let _ = devs.insert(mac, DevStats::default(), 0);
    }
}

/// reloadPrefixes → { ok }（netifd hotplug 调用）
unsafe extern "C" fn handle_reload_prefixes(
    ctx: *mut ubus::ubus_context,
    _obj: *mut ubus::ubus_object,
    req: *mut ubus::ubus_request_data,
    _method: *const c_char,
    _msg: *mut ubus::blob_attr,
) -> c_int {
    let n = match with_daemon(|d| unsafe {
        let n = crate::netif::refresh(d)?;
        crate::totals::detect_upstream(d);
        d.last_attr_mono = 0;
        Ok::<usize, String>(n)
    }) {
        Some(Ok(n)) => n,
        Some(Err(e)) => {
            eprintln!("[zen-trafficd] reloadPrefixes: {e}");
            return ubus::UBUS_STATUS_UNKNOWN_ERROR;
        }
        None => return ubus::UBUS_STATUS_NOT_SUPPORTED,
    };
    let mut b = reply(ctx, req);
    blobmsg_add_bool(&mut b, cs(b"ok\0"), true);
    ubus::blobmsg_add_u32(&mut b, cs(b"prefixes\0"), n as u32);
    send(ctx, req, &mut b);
    ubus::UBUS_STATUS_OK
}

// ---------------------------------------------------------------------------
// reply 字段辅助
// ---------------------------------------------------------------------------

unsafe fn add_str(b: &mut ubus::blob_buf, name: &[u8], val: &str) {
    let cname = CString_of(val);
    ubus::blobmsg_add_string(b, name.as_ptr().cast(), cname.as_ptr());
}

unsafe fn add_opt_str(b: &mut ubus::blob_buf, name: &[u8], val: &Option<String>) {
    if let Some(v) = val {
        add_str(b, name, v);
    }
}

fn CString_of(s: &str) -> std::ffi::CString {
    std::ffi::CString::new(s).unwrap_or_default()
}

fn cstr_of(s: &str) -> std::ffi::CString {
    CString_of(s)
}

// blobmsg_add_bool（libubox inline：BLOBMSG_TYPE_BOOL = INT8 单字节）
mod blob_bool {
    use zen_ubus_sys as ubus;
    use std::os::raw::c_char;

    /// # Safety
    /// buf 指针必须有效。
    pub unsafe fn add_bool(buf: *mut ubus::blob_buf, name: *const c_char, val: bool) {
        ubus::blobmsg_add_field(
            buf,
            ubus::BLOBMSG_TYPE_INT8,
            name,
            &(val as u8) as *const u8 as *const std::os::raw::c_void,
            1,
        );
    }
}

use blob_bool::add_bool as blobmsg_add_bool;

// ---------------------------------------------------------------------------
// 对象注册 + uloop timer
// ---------------------------------------------------------------------------

static mut OBJ: std::mem::MaybeUninit<ubus::ubus_object> = std::mem::MaybeUninit::uninit();
static mut OBJ_TYPE: std::mem::MaybeUninit<ubus::ubus_object_type> =
    std::mem::MaybeUninit::uninit();
static mut TICK: std::mem::MaybeUninit<ubus::uloop_timeout> = std::mem::MaybeUninit::uninit();
static mut APP_POLL: std::mem::MaybeUninit<ubus::uloop_timeout> = std::mem::MaybeUninit::uninit();

unsafe fn arm_app_poll() {
    let timer=std::ptr::addr_of_mut!(APP_POLL).cast::<ubus::uloop_timeout>();
    timer.write(ubus::uloop_timeout {list:std::mem::zeroed(),pending:false,
        cb:Some(app_poll_cb),time:std::mem::zeroed()});
    ubus::uloop_timeout_set(timer,20);
}

unsafe extern "C" fn app_poll_cb(timer:*mut ubus::uloop_timeout) {
    if SHUTDOWN.load(std::sync::atomic::Ordering::SeqCst) {return;}
    with_daemon(|d| {
        // First establish the device counter baseline before enabling DPI.
        if d.last_tick_mono!=0 {d.app_engine.poll(&mut d.bpf,&mut d.app_usage);}
    });
    ubus::uloop_timeout_set(timer,20);
}

/// uloop_init → ubus_connect → ubus_add_object → ubus_add_uloop → 启动 1s tick。
/// 返回 ctx 供退出时 ubus_free。
pub unsafe fn start() -> Result<*mut ubus::ubus_context, String> {
    if ubus::uloop_init() != 0 {
        return Err("uloop_init 失败".into());
    }

    let ctx = ubus::ubus_connect(std::ptr::null());
    if ctx.is_null() {
        return Err("ubus_connect 失败（rpcd/ubusd 未运行？）".into());
    }

    let obj_type = std::ptr::addr_of_mut!(OBJ_TYPE).cast::<ubus::ubus_object_type>();
    obj_type.write(ubus::ubus_object_type {
        name: cs(b"zen.traffic\0"),
        id: 0,
        methods: METHODS.as_ptr(),
        n_methods: METHODS.len() as c_int,
    });

    let obj = std::ptr::addr_of_mut!(OBJ).cast::<ubus::ubus_object>();
    obj.write(ubus::ubus_object {
        avl: std::mem::zeroed(),
        name: cs(b"zen.traffic\0"),
        id: 0,
        path: std::ptr::null(),
        obj_type,
        subscribe_cb: None,
        has_subscribers: false,
        methods: METHODS.as_ptr(),
        n_methods: METHODS.len() as c_int,
    });

    let rc = ubus::ubus_add_object(ctx, obj);
    if rc != ubus::UBUS_STATUS_OK {
        let err = format!("ubus_add_object 失败 rc={rc}");
        ubus::ubus_free(ctx);
        return Err(err);
    }

    ubus::ubus_add_uloop(ctx);

    let tick = std::ptr::addr_of_mut!(TICK).cast::<ubus::uloop_timeout>();
    tick.write(ubus::uloop_timeout {
        list: std::mem::zeroed(),
        pending: false,
        cb: Some(tick_cb),
        time: std::mem::zeroed(),
    });
    ubus::uloop_timeout_set(tick, TICK_MS);
    arm_app_poll();

    Ok(ctx)
}

/// 1s tick 回调：daemon.tick() + SHUTDOWN 双保险退出
unsafe extern "C" fn tick_cb(t: *mut ubus::uloop_timeout) {
    if SHUTDOWN.load(std::sync::atomic::Ordering::SeqCst) {
        ubus::uloop_cancelled = true;
        return;
    }
    with_daemon(|d| d.tick());
    ubus::uloop_timeout_set(t, TICK_MS);
}

/// ubus 不可用时的降级：仍挂 1s timer 维持采集（uloop_run 不至于空转阻塞）
pub unsafe fn arm_tick_only() {
    if ubus::uloop_init() != 0 {
        return;
    }
    let tick = std::ptr::addr_of_mut!(TICK).cast::<ubus::uloop_timeout>();
    tick.write(ubus::uloop_timeout {
        list: std::mem::zeroed(),
        pending: false,
        cb: Some(tick_cb),
        time: std::mem::zeroed(),
    });
    ubus::uloop_timeout_set(tick, TICK_MS);
    arm_app_poll();
}

/// 信号处理（SIGTERM/SIGINT）：置位 + 写 uloop 取消标志（spike Step 5 同款）
pub extern "C" fn on_signal(_sig: c_int) {
    SHUTDOWN.store(true, std::sync::atomic::Ordering::SeqCst);
    unsafe {
        ubus::uloop_cancelled = true;
    }
}

pub fn shutting_down() -> bool {
    SHUTDOWN.load(std::sync::atomic::Ordering::SeqCst)
}
