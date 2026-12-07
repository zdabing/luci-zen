'use strict';
'require baseclass';
'require rpc';
'require view.zen.zen-format as fmt';
'require view.zen.zen-identity as identity';
'require view.zen.zen-p2p-controls as p2pControls';
const calls={
 rename:rpc.declare({object:'zen.traffic',method:'setHostname',params:['mac','host'],reject:true}),
 policy:rpc.declare({object:'zen.traffic',method:'getDevicePolicy',params:['mac'],reject:true}),
 setPolicy:rpc.declare({object:'zen.traffic',method:'setDevicePolicy',params:['json'],reject:true}),
 binding:rpc.declare({object:'zen.device',method:'getBinding',params:['mac'],reject:true}),
 setBinding:rpc.declare({object:'zen.device',method:'setBinding',params:['mac','ip','enabled'],reject:true}),
 access:rpc.declare({object:'session',method:'access',params:['scope','object','function'],reject:true}),
 history:rpc.declare({object:'zen.traffic',method:'getInternetHistory',params:['agg','mac'],reject:true}),
 clock:rpc.declare({object:'zen.traffic',method:'getNotifications',reject:true})
};
const decode=response=>response&&typeof response.json==='string'?JSON.parse(response.json):response;
const checked=response=>{const value=decode(response);if(!value||value.ok!==true)throw Error(value?.error||'operation_failed');return value;};
const errors={ip_conflict:_('This IP address is already in use by another device.'),outside_lan:_('The IP address must belong to a LAN with DHCP enabled.'),router_ip:_('The router address cannot be reserved.'),invalid_ip:_('Enter a valid IPv4 address.'),shared_binding:_('This reservation is shared by multiple devices. Edit it on the DHCP page.'),ambiguous_binding:_('Multiple reservations match this device. Resolve them on the DHCP page.'),busy:_('Another operation is in progress. Try again shortly.'),dhcp_reload_failed:_('DHCP reload failed. The previous configuration was restored.'),rollback_failed:_('Rollback failed. Check the DHCP configuration and service.'),rollback_conflict:_('The configuration changed concurrently. Check DHCP settings.'),policy_storage_failed:_('Saving failed. The previous device policy was restored.'),policy_rollback_failed:_('Rollback failed. Check the device policy.'),hardware_offload_or_interface_unavailable:_('Hardware offload or unavailable interfaces prevent this policy. Check the traffic service.'),invalid_rate:_('Enter valid rate limits.'),policy_apply_failed:_('The kernel device policy could not be updated.'),operation_failed:_('Operation failed. Please retry.')};
const errorText=error=>errors[error?.message]||_('Operation failed. Check permissions and services, then retry.');
const accessCache=new Map();
const checkAccess=(object,method)=>{
 const key=object+':'+method;
 let pending=accessCache.get(key);
 if(!pending){
  pending=calls.access('ubus',object,method)
   .then(result=>result===true||result?.access===true)
   .catch(error=>{accessCache.delete(key);throw error;});
  accessCache.set(key,pending);
 }
 return pending;
};
async function usageSummary(mac){
 const raw=await calls.history('day',mac);
 const data=decode(raw);
 const today=typeof data?.today==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(data.today)?data.today:decode(await calls.clock())?.today;
 if(!Array.isArray(data?.days))throw Error('usage_unavailable');
 const sumRows=rows=>rows.reduce((sum,row)=>({upload:sum.upload+Math.max(0,Number(row.upload)||0),download:sum.download+Math.max(0,Number(row.download)||0)}),{upload:0,download:0});
 return {today:today?sumRows(data.days.filter(row=>row.date===today)):null,total:sumRows(data.days)};
}

 const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;};
 const ACT_ICONS={
  rename:['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7','M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4 9.4-9.4Z'],
  limit:['M13 2 3 14h9l-1 8 10-12h-9l1-8Z'],
  ip:['M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z','M12 10m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0'],
  block:['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z','M5 5l14 14']
 };
 function actIcon(key){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','14');svg.setAttribute('height','14');
  svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');
  svg.setAttribute('stroke-width','1.9');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
  svg.setAttribute('aria-hidden','true');
  for(const d of (ACT_ICONS[key]||ACT_ICONS.rename)){const p=document.createElementNS(ns,'path');p.setAttribute('d',d);svg.append(p);}
  return svg;
 }
 let prefetchBound=false,lastPrefetchRow=null;
 function bindRowPrefetch(){
  if(prefetchBound)return;prefetchBound=true;
  const trigger=ev=>{
   const row=ev.target?.closest?.('.zen-dash-dev-row[data-mac]');
   if(!row||row===lastPrefetchRow)return;
   lastPrefetchRow=row;
   const mac=row.dataset.mac||'';
   if(mac)p2pControls.prefetch?.(mac);
  };
  document.addEventListener('pointerover',trigger,{passive:true});
  document.addEventListener('focusin',trigger,{passive:true});
 }
 function install(owner,options={}){
  owner.zenControlOptions={...owner.zenControlOptions,...options};
  bindRowPrefetch();
  if(owner.zenControlsInstalled)return;owner.zenControlsInstalled=true;
  const original=owner.openDetail;
  owner.openDetail=function(entry){
   if(this.activeDetail===entry)return;
   original.call(this,entry);
   const dialog=this.detailDialog,body=dialog.querySelector('.zen-drawer-body'),footer=dialog.querySelector('.zen-drawer-footer'),device=entry.d;
   dialog.classList.add('rf-device-detail');
   const state={limit:null,fixedIP:'',blocked:false},allowed=new Map(),ready=new Map();let saving=false;
   const subtitle=dialog.querySelector('.zen-drawer-subtitle');
   const actions=el('div','rf-detail-actions');actions.setAttribute('aria-label',_('Device actions'));
   const buttons=new Map();
   const tipMap={rename:'重命名设备',limit:'设置上传/下载限速',ip:'绑定固定 IP 地址',block:'拉黑（禁止联网）'};
   for(const [key,label]of [['rename',_('Rename')],['limit',_('Rate limit')],['ip',_('Reserve IP')],['block',_('Block')]]){
    const button=el('button',key==='block'?'rf-detail-danger':'');button.type='button';button.disabled=true;button.dataset.deviceAction=key;button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-label',tipMap[key]||label);button.dataset.tip=tipMap[key]||label;
    button.append(actIcon(key),el('span','rf-act-label',label));
    actions.append(button);buttons.set(key,button);
   }
   const policy=el('div','rf-detail-policy'),editor=el('section','rf-detail-editor');editor.hidden=true;editor.id='rf-device-editor';
   for(const button of buttons.values())button.setAttribute('aria-controls',editor.id);
   const message=el('p','rf-detail-message');message.setAttribute('role','status');message.hidden=true;
   const usage=el('section','rf-detail-usage'),usageHead=el('div','rf-detail-section-head'),usageTitleWrap=el('div','rf-detail-title-wrap');
   usageTitleWrap.append(el('h3','',_('Internet usage by device')),el('span','rf-detail-ebpf-pill','eBPF'));
   usageHead.append(usageTitleWrap);
   const history=footer.querySelector('a');if(history){history.className='rf-detail-history';history.textContent=_('History analysis ↗');usageHead.append(history);}
   const makeUsageCol=labelText=>{
    const col=el('div','rf-detail-usage-col'),lbl=el('span','rf-detail-usage-label',labelText),tot=el('strong','rf-detail-total','—'),dirs=el('div','rf-detail-usage-directions');
    const upEl=el('span','rf-up','↑ —'),dnEl=el('span','rf-down','↓ —');
    dirs.append(upEl,dnEl);col.append(lbl,tot,dirs);
    return {col,tot,upEl,dnEl};
   };
   const usageGrid=el('div','rf-detail-usage-grid'),todayBox=makeUsageCol(_('Today')),totalBox=makeUsageCol(_('Total'));
   usageGrid.append(todayBox.col,totalBox.col);
   usage.append(usageHead,usageGrid);
   const rates=body.querySelector('.zen-device-live'),facts=body.querySelector('.zen-device-facts');
   const rateNodes=new Map([...rates.querySelectorAll('[data-rate]')].map(node=>[node.dataset.rate,node]));
   rates.classList.add('rf-detail-rate-table');rates.replaceChildren(el('span','rf-detail-table-label',_('Current speed')),el('span','rf-up',_('↑ Upload')),el('span','rf-down',_('↓ Download')));
   for(const [tag,cls,label,up,down]of [['WAN','is-wan',_('Internet'),'wan_tx_r','wan_rx_r'],['LAN','is-lan',_('LAN'),'lan_tx_r','lan_rx_r']]){
    const lblCell=el('span','rf-detail-table-label rf-scope-cell');
    lblCell.append(el('span','rf-scope-tag '+cls,tag),document.createTextNode(label));
    rates.append(lblCell,rateNodes.get(up),rateNodes.get(down));
   }
   facts.classList.add('rf-detail-facts');
   const info=el('section','rf-detail-info');info.append(el('h3','',_('Connection details')),facts);
   const columns=el('div','rf-detail-columns'),leftCol=el('div','rf-detail-col-left'),rightCol=el('div','rf-detail-col-right');
   leftCol.append(usage,rates,info);columns.append(leftCol,rightCol);
   const heading=dialog.querySelector('.zen-drawer-heading'),closeBtn=heading?.querySelector('.zen-drawer-close'),titleBox=heading?.querySelector('div:first-child');
   if(titleBox){
    const infoObj=identity.identify(device);
    const avatar=el('span','rf-detail-avatar zen-dash-dev-icon');
    avatar.dataset.deviceType=infoObj.type;
    avatar.append(identity.glyph(infoObj,20));
    const headId=el('div','rf-detail-identity');
    titleBox.before(headId);
    headId.append(avatar,titleBox);
   }
   if(closeBtn){closeBtn.dataset.tip='关闭弹窗';closeBtn.setAttribute('aria-label','关闭弹窗');}
   if(heading&&closeBtn)heading.insertBefore(actions,closeBtn);
   else if(heading)heading.append(actions);
   body.replaceChildren(policy,editor,message,columns);
   p2pControls.mount(rightCol,device.mac);
   const p2pDetails=rightCol.querySelector('.zen-p2p-settings');if(p2pDetails&&window.innerWidth>=768)p2pDetails.open=true;
   const ctBtn=footer.querySelector('[data-ct-btn]');
   const identityButton=footer.querySelector('button:not([data-ct-btn])');
   footer.replaceChildren(el('span','rf-detail-preview',document.body.dataset.previewReady==='true'?_('Example data'):_('Device management')));
   const footerActions=el('div','rf-detail-footer-actions');
   if(ctBtn){footerActions.append(ctBtn);}
   if(identityButton){identityButton.textContent=_('Device identity');footerActions.append(identityButton);}
   if(footerActions.children.length)footer.append(footerActions);
   function sync(){
    const badge=el('span','rf-status-badge '+(device.online?'is-online':'is-offline'));
    badge.append(el('i','rf-status-dot'),el('span','rf-status-text',device.online?_('Online'):_('Offline')));
    const medium=device.conn==='wifi'?_('Wi-Fi')+(device.band?' · '+device.band:''):device.conn==='wired'?_('Wired'):device.conn||'';
    const parts=[badge];if(medium)parts.push(el('span','rf-sub-chip',medium));
    const idStr=[device.ip4,device.mac].filter(Boolean).join(' · ');
    if(idStr)parts.push(el('span','rf-sub-mono',idStr));
    subtitle.replaceChildren(...parts);
    policy.replaceChildren();
    if(state.limit)policy.append(el('span','',_('Limit ↑ ')+(state.limit.upload||_('Unlimited'))+' / ↓ '+(state.limit.download||_('Unlimited'))+' Mbps'));
    if(state.fixedIP)policy.append(el('span','',_('Fixed IP ')+state.fixedIP));
    if(state.blocked)policy.append(el('span','rf-detail-danger',_('Blocked')));
    policy.hidden=!policy.children.length;
    const blockTxt=state.blocked?_('Unblock'):_('Block');
    const ipTxt=state.fixedIP?_('Fixed IP'):_('Reserve IP');
    const blockTip=state.blocked?'解除拉黑（恢复联网）':'拉黑（禁止联网）';
    const ipTip=state.fixedIP?('已绑定固定 IP：'+state.fixedIP+'（点击修改）'):'绑定固定 IP 地址';
    const limitTip=state.limit?('当前限速（点击调整）'):'设置上传/下载限速';
    const blockBtn=buttons.get('block'),ipBtn=buttons.get('ip'),limitBtn=buttons.get('limit'),renameBtn=buttons.get('rename');
    const blockLbl=blockBtn.querySelector('.rf-act-label');if(blockLbl)blockLbl.textContent=blockTxt;
    const ipLbl=ipBtn.querySelector('.rf-act-label');if(ipLbl)ipLbl.textContent=ipTxt;
    renameBtn.dataset.tip='重命名设备';renameBtn.setAttribute('aria-label','重命名设备');
    limitBtn.dataset.tip=limitTip;limitBtn.setAttribute('aria-label',limitTip);
    ipBtn.dataset.tip=ipTip;ipBtn.setAttribute('aria-label',ipTip);
    blockBtn.dataset.tip=blockTip;blockBtn.setAttribute('aria-label',blockTip);
    limitBtn.classList.toggle('rf-detail-action-set',!!state.limit);
    ipBtn.classList.toggle('rf-detail-action-set',!!state.fixedIP);
   }
   function closeEditor(){editor.hidden=true;editor.replaceChildren();for(const button of buttons.values())button.setAttribute('aria-expanded','false');}
   function notify(text){message.hidden=false;message.textContent=text;}
   function applyPolicy(value){state.blocked=!!value.blocked;state.limit=value.upload_kbps||value.download_kbps?{upload:value.upload_kbps/1000||'',download:value.download_kbps/1000||''}:null;}
   function availability(){
    for(const [key,button]of buttons){
     const can=!!allowed.get(key);
     button.disabled=saving||!can||!ready.get(key);
     if(!can&&ready.get(key))button.dataset.tip=_('Device management permission is required.');
    }
    sync();
   }
   function busy(value){saving=value;for(const input of editor.querySelectorAll('input,button'))input.disabled=value;availability();}
   async function run(operation,success,error){
    if(saving)return;busy(true);
    try{await operation();sync();closeEditor();notify(success);}
    catch(failure){error.hidden=false;error.textContent=errorText(failure);}
    finally{busy(false);}
   }
   async function load(){
    message.hidden=true;
    ready.set('rename',true);
    const results=await Promise.allSettled([
     ...[['rename','zen.traffic','setHostname'],['limit','zen.traffic','setDevicePolicy'],['block','zen.traffic','setDevicePolicy'],['ip','zen.device','setBinding']].map(async([key,object,method])=>{allowed.set(key,await checkAccess(object,method));}),
     calls.policy(device.mac).then(checked).then(value=>{applyPolicy(value.policy);ready.set('limit',true);ready.set('block',true);if(value.enforceable===false&&(state.limit||state.blocked))notify(_('Hardware offload or the current interface state may bypass device policies.'));}),
     calls.binding(device.mac).then(checked).then(value=>{state.fixedIP=value.bound?value.ip:'';ready.set('ip',true);})
    ]);
    sync();availability();
    if(results.some(result=>result.status==='rejected')){
     notify(_('Some device settings could not be loaded.'));const retry=el('button','rf-detail-retry',_('Retry'));retry.type='button';retry.addEventListener('click',()=>{retry.disabled=true;load();});message.append(' ',retry);
    }
   }
   const fillUsageBox=(box,val)=>{
    if(!box||!val)return;
    const ul=Math.max(0,Number(val.upload)||0),dl=Math.max(0,Number(val.download)||0);
    box.tot.textContent=fmt.fmtBytes(ul+dl);
    box.upEl.textContent='↑ '+fmt.fmtBytes(ul);
    box.dnEl.textContent='↓ '+fmt.fmtBytes(dl);
   };
   const cachedToday=owner.zenControlOptions.getUsage?.(device.mac);
   const cachedTotal=owner.zenControlOptions.getTotalUsage?.(device.mac);
   if(cachedToday)fillUsageBox(todayBox,cachedToday);
   if(cachedTotal)fillUsageBox(totalBox,cachedTotal);
   if(!cachedToday||!cachedTotal){
    usageSummary(device.mac).then(summary=>{
     if(!dialog.isConnected)return;
     if(!cachedToday&&summary.today)fillUsageBox(todayBox,summary.today);
     if(!cachedTotal&&summary.total)fillUsageBox(totalBox,summary.total);
    }).catch(()=>{});
   }
   function edit(key){
    const trigger=buttons.get(key),wasOpen=trigger.getAttribute('aria-expanded')==='true';closeEditor();message.hidden=true;if(wasOpen)return;
    trigger.setAttribute('aria-expanded','true');editor.hidden=false;
    const form=el('form'),heading=el('h3','',({rename:_('Rename'),limit:_('Device rate limits'),ip:_('Fixed IP'),block:state.blocked?_('Unblock'):_('Block device')})[key]),fields=el('div','rf-detail-fields'),controls=el('div','rf-detail-form-actions');
    const save=el('button','rf-detail-save',key==='block'?_('Confirm'):_('Save')),cancel=el('button','',_('Cancel'));save.type='submit';cancel.type='button';cancel.addEventListener('click',()=>{closeEditor();trigger.focus();});controls.append(cancel,save);
    const inputs={};
    function input(name,label,value,type='text'){
     const field=el('label'),node=el('input');node.name=name;node.type=type;node.value=value;field.append(el('span','',label),node);fields.append(field);inputs[name]=node;return node;
    }
    if(key==='rename'){const node=input('name',_('Device name'),device.host||'');node.required=true;node.maxLength=32;}
    if(key==='limit'){
     for(const [name,label]of [['upload',_('Upload · Mbps')],['download',_('Download · Mbps')]]){const node=input(name,label,state.limit?.[name]||'','number');node.min='0';node.max='100000';node.step='0.1';node.placeholder=_('Unlimited');}
     const reset=el('button','rf-detail-reset',_('Remove limits'));reset.type='button';reset.addEventListener('click',()=>run(async()=>{const response=checked(await calls.setPolicy(JSON.stringify({action:'limit',mac:device.mac,upload_kbps:0,download_kbps:0})));applyPolicy(response.policy);},_('Rate limits removed.'),error));if(state.limit)controls.prepend(reset);
    }
    if(key==='ip'){
     const node=input('address',_('IPv4 address'),state.fixedIP||device.ip4||'');node.required=true;node.inputMode='decimal';
     const reset=el('button','rf-detail-reset',_('Remove reservation'));reset.type='button';reset.addEventListener('click',()=>run(async()=>{checked(await calls.setBinding(device.mac,'',false));state.fixedIP='';},_('IP reservation removed.'),error));if(state.fixedIP)controls.prepend(reset);
    }
    if(key==='block')fields.append(el('p','',state.blocked?_('Restore Internet access for this device.'):_('Block Internet access for this device.')));
    const error=el('p','rf-detail-error');error.setAttribute('role','alert');error.hidden=true;
    form.append(heading,fields,error,controls);editor.append(form);
    form.addEventListener('submit',async event=>{
     event.preventDefault();error.hidden=true;
     if(key==='rename'){
      const value=inputs.name.value.trim();if(!value){error.textContent=_('Enter a device name.');error.hidden=false;return;}
      await run(async()=>{checked(await calls.rename(device.mac,value));device.host=value;for(const current of owner.devs||[])if(current.mac===device.mac)current.host=value;owner.render(owner.devs||[]);},_('Device name updated.'),error);return;
     }
     if(key==='limit'){
      const upload=Number(inputs.upload.value||0),download=Number(inputs.download.value||0);
      if(!Number.isFinite(upload)||!Number.isFinite(download)||upload<0||download<0||upload>100000||download>100000){error.textContent=_('Enter valid rate limits.');error.hidden=false;return;}
      await run(async()=>{const response=checked(await calls.setPolicy(JSON.stringify({action:'limit',mac:device.mac,upload_kbps:Math.round(upload*1000),download_kbps:Math.round(download*1000)})));applyPolicy(response.policy);},_('Rate limits saved.'),error);return;
     }
     if(key==='ip'){
      const value=inputs.address.value.trim(),parts=value.split('.');
      if(parts.length!==4||parts.some(part=>!/^\d{1,3}$/.test(part)||Number(part)>255)){error.textContent=_('Enter a valid IPv4 address.');error.hidden=false;return;}
      await run(async()=>{const response=checked(await calls.setBinding(device.mac,value,true));state.fixedIP=response.ip;},_('IP reservation saved. It takes effect at the next DHCP renewal.'),error);return;
     }
     if(key==='block'){const next=!state.blocked;await run(async()=>{const response=checked(await calls.setPolicy(JSON.stringify({action:'block',mac:device.mac,blocked:next})));applyPolicy(response.policy);},next?_('Internet access blocked.'):_('Internet access restored.'),error);}
    });
    (Object.values(inputs)[0]||save).focus({preventScroll:true});
   }
   for(const [key,button]of buttons)button.addEventListener('click',()=>{
    edit(key);
   });
   sync();load();
  };
 }
return baseclass.extend({install});
