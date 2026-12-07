'use strict';
'require baseclass';
'require rpc';
'require ui';
'require view.zen.zen-icons as icons';
'require view.zen.zen-vendors as vendors';
'require view.zen.zen-brand-icons as brandIcons';
'require view.zen.zen-select as picker';

const BRANDS = {
 realme: ['realme','R','#e7b900'], xiaomi: ['Xiaomi','mi','#f57921'],
 apple: ['Apple','A','#64748b'], samsung: ['Samsung','S','#2563eb'],
 huawei: ['Huawei','H','#dc2626'], honor: ['HONOR','H','#7658dd'],
 oppo: ['OPPO','O','#159447'], vivo: ['vivo','V','#2563eb'],
 oneplus: ['OnePlus','1+','#dc2626'], google: ['Google','G','#4285f4'],
 motorola: ['Motorola','M','#1769aa'], lenovo: ['Lenovo','L','#e2231a'],
 ugreen: ['UGREEN','U','#13875c'], synology: ['Synology','S','#475569'], qnap: ['QNAP','Q','#186cb6'],
 fnos: ['fnOS','F','#0284c7'], docker: ['Docker','D','#0db7ed'],
 windows: ['Windows','W','#0078d4'], intel: ['Intel','I','#0068b5'],
 midea: ['Midea','M','#0ea5e9'], haier: ['Haier','H','#005aaa'],
 gree: ['GREE','G','#2563eb'], hisense: ['Hisense','H','#009688'],
 tcl: ['TCL','T','#dc2626'], skyworth: ['Skyworth','S','#0284c7'],
 tuya: ['Tuya','T','#f97316'], aqara: ['Aqara','A','#0f766e'],
 roborock: ['Roborock','R','#475569'], dreame: ['Dreame','D','#64748b'],
 hikvision: ['Hikvision','H','#dc2626'], tplink: ['TP-Link','TP','#06b6d4'],
 espressif: ['Espressif','E','#b45309'], smarttv: ['Smart TV','TV','#6366f1']
};
const NAMES = [[/realme|真我/i,'realme'],[/redmi|xiaomi|poco|小米|红米|yeelight|viomi|deerma/i,'xiaomi'],[/iphone|ipad|macbook|apple|苹果/i,'apple'],
 [/samsung|galaxy|三星/i,'samsung'],[/huawei|harmony|华为/i,'huawei'],[/honor|荣耀/i,'honor'],[/oneplus|一加/i,'oneplus'],
 [/oppo/i,'oppo'],[/vivo|iqoo/i,'vivo'],[/pixel|google/i,'google'],[/motorola|moto[-_ ]/i,'motorola'],
 [/lenovo|thinkpad|ideapad/i,'lenovo'],[/ugreen|\bdxp\d+/i,'ugreen'],[/synology|diskstation/i,'synology'],[/qnap/i,'qnap'],
 [/fnos|fnnas|飞牛/i,'fnos'],[/docker/i,'docker'],[/midea|美的|colmo/i,'midea'],[/haier|海尔|casarte/i,'haier'],
 [/gree|格力/i,'gree'],[/hisense|海信/i,'hisense'],[/\btcl\b|ffalcon|雷鸟/i,'tcl'],[/skyworth|coocaa|创维/i,'skyworth'],
 [/tuya|涂鸦/i,'tuya'],[/aqara|lumi|绿米/i,'aqara'],[/roborock|石头/i,'roborock'],[/dreame|追觅/i,'dreame'],
 [/hikvision|ezviz|海康|萤石/i,'hikvision'],[/tp-?link/i,'tplink'],[/espressif|\besp[-_]?\d+/i,'espressif'],
 [/(?:^|[-_ ])(?:desktop|laptop|win\d+|surface)/i,'windows']];
const BRAND_TYPES = {
 midea: 'iot', haier: 'iot', gree: 'iot', tuya: 'iot', aqara: 'iot',
 roborock: 'iot', dreame: 'iot', espressif: 'iot', hikvision: 'iot',
 hisense: 'tv', tcl: 'tv', skyworth: 'tv', smarttv: 'tv',
 tplink: 'router', docker: 'nas', fnos: 'nas', ugreen: 'nas', synology: 'nas', qnap: 'nas',
 windows: 'desktop', intel: 'desktop',
 apple: 'phone', xiaomi: 'phone', huawei: 'phone', honor: 'phone', oppo: 'phone',
 vivo: 'phone', realme: 'phone', oneplus: 'phone', samsung: 'phone', google: 'phone', motorola: 'phone', lenovo: 'laptop'
};
const LABELS = {
 xiaomi: '小米设备', honor: '荣耀设备', apple: '苹果设备', oppo: 'OPPO 设备',
 huawei: '华为设备', vivo: 'vivo 设备', realme: '真我设备', oneplus: '一加设备',
 samsung: '三星设备', google: 'Google 设备', motorola: '摩托罗拉设备', lenovo: '联想设备',
 ugreen: '绿联 NAS', synology: '群晖 NAS', qnap: '威联通 NAS', fnos: '飞牛 NAS',
 midea: '美的家电', haier: '海尔家电', gree: '格力家电', hisense: '海信电视',
 tcl: 'TCL 电视', skyworth: '创维电视', tuya: '涂鸦智能', aqara: '绿米智能',
 roborock: '石头扫地机', dreame: '追觅设备', hikvision: '海康/萤石', tplink: 'TP-Link 设备',
 espressif: 'ESP 智能家居', smarttv: '智能电视/盒子', windows: 'Windows 电脑',
 intel: 'Intel 网卡设备', docker: 'Docker 容器'
};
const get = rpc.declare({object:'uci',method:'get',params:['config','section'],expect:{values:{}},reject:true});
const set = rpc.declare({object:'uci',method:'set',params:['config','section','values'],reject:true});
const commit = rpc.declare({object:'uci',method:'commit',params:['config'],reject:true});
let saved = {}, loading;
const key = mac => 'device_' + String(mac||'').replace(/:/g,'').toLowerCase();
const TYPES = {phone:_('Phone'),tablet:_('Tablet'),desktop:_('Desktop'),laptop:_('Laptop'),nas:'NAS',tv:_('TV'),router:_('Router'),iot:_('Smart device'),unknown:_('Unknown')};

function identify(d) {
 let custom;
 try { custom=JSON.parse(saved[key(d.mac)]||'null'); } catch(e) {}
 const host=String(d.host||'');
 const match=NAMES.find(([re])=>re.test(host));
 const macVendor=match ? null : vendors.lookup(d.mac);
 const trafficHint=!match && !macVendor && d.hint && BRANDS[d.hint] ? d.hint : null;
 const automatic=match ? match[1] : (macVendor || trafficHint);
 const brand=custom && custom.brand ? custom.brand : automatic;
 let type=custom && custom.type ? custom.type : icons.inferType(host,d.conn);
 if(type==='unknown'&&brand&&BRAND_TYPES[brand]) type=BRAND_TYPES[brand];
 // Host names are user editable. Show them as reported models only when the
 // name itself identifies a phone; MAC vendor data never implies a model.
 const reported=match && type==='phone' ? host.replace(match[0],'').replace(/^[\s_-]+/,'').replace(/[-_]+/g,' ') : '';
 const model=custom && custom.model ? custom.model : (/\d/.test(reported) ? reported : '');
 const known=BRANDS[brand];
 return {type,brand:known ? brand : '',name:known ? known[0] : '',model,
  source:custom && (custom.brand||custom.type||custom.model) ? 'manual' : match ? 'name' : macVendor ? 'mac' : trafficHint ? 'traffic' : ''};
}

function displayName(d, fallback) {
 const raw=String(d?.host||'').trim();
 if(raw&&raw!=='*') return raw;
 const info=identify(d||{});
 const tail=String(d?.mac||'').replace(/:/g,'').slice(-4).toLowerCase();
 if(info.brand&&LABELS[info.brand]) return tail?`${LABELS[info.brand]} · ${tail}`:LABELS[info.brand];
 if(vendors.isPrivate?.(d?.mac)) return tail?`随机 MAC 设备 · ${tail}`:(fallback||d?.mac||'');
 return fallback||d?.ip4||d?.ip6||d?.mac||'';
}

return baseclass.extend({
 identify, displayName, BRANDS, LABELS,
 load() { return loading || (loading=get('zen','device_identity').then(values=>{saved=values||{};}).catch(()=>{})); },
 glyph(info,size) {
  if(!info.brand) return icons.typeIcon(info.type,size);
  const b=BRANDS[info.brand];
  const badge=E('span',{'class':'zen-device-brand','aria-hidden':'true',style:'--device-brand-color:'+b[2]},b[1]);
  const art=brandIcons.brand(info.brand,size||28,()=>{badge.classList.remove('zen-device-brand-art');badge.replaceChildren(b[1]);});
  if(art){badge.classList.add('zen-device-brand-art');badge.replaceChildren(art);}
  return badge;
 },
 edit(d,changed) {
  let previous={};try {previous=JSON.parse(saved[key(d.mac)]||'{}');}catch(e){}
  const brand=E('select',{},[E('option',{value:''},_('Automatic')),
   ...Object.entries(BRANDS).map(([id,b])=>E('option',{value:id},b[0]))]);brand.value=previous.brand||'';
  const type=E('select',{},[E('option',{value:''},_('Automatic')),
   ...Object.keys(icons.ICON_BY_TYPE).map(id=>E('option',{value:id},TYPES[id]))]);type.value=previous.type||'';
  const model=E('input',{type:'text',maxlength:64,value:previous.model||'',placeholder:_('Automatic')});
  const error=E('p',{role:'alert','class':'zen-identity-error',hidden:true});
  const save=E('button',{type:'button','class':'cbi-button cbi-button-positive',click:async()=>{
   save.disabled=true;error.hidden=true;
   const value=JSON.stringify({brand:brand.value,type:type.value,model:model.value.trim()});
   try {await set('zen','device_identity',{[key(d.mac)]:value});await commit('zen');saved[key(d.mac)]=value;ui.hideModal();changed();}
   catch(e){error.textContent=_('Unable to save device identity');error.hidden=false;}
   finally{save.disabled=false;}
  }},_('Save'));
  const body = E('div', { 'class': 'zen-modal-body' }, [
   E('p', {}, d.host || d.ip4 || d.mac),
   E('div', { 'class': 'zen-identity-form' }, [
    E('label', { 'class': 'zen-modal-field' }, [E('span', {}, _('Brand')), brand]),
    E('label', { 'class': 'zen-modal-field' }, [E('span', {}, _('Device type')), type]),
    E('label', { 'class': 'zen-modal-field' }, [E('span', {}, _('Model')), model])
   ]),
   E('p', {}, _('Automatic uses device names and MAC vendors. Private MAC addresses cannot identify a brand.')),
   error
  ]);
  const actions = E('div', { 'class': 'zen-modal-actions' }, [
   E('button', { type: 'button', 'class': 'cbi-button', click: () => ui.hideModal() }, _('Cancel')),
   save
  ]);
  ui.showModal(_('Device identity'), [body, actions]);
  picker.enhance(brand);
  picker.enhance(type);
 }
});
