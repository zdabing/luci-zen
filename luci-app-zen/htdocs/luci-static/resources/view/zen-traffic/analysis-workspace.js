'use strict';
'require baseclass';
'require rpc';
'require view.zen-traffic.device-timeline as deviceTimeline';
'require view.zen-traffic.style as trafficStyle';
const callStatus=rpc.declare({object:'zen.traffic',method:'getStatus'});
const callUsage=rpc.declare({object:'zen.traffic',method:'getWanUsage',reject:true});
const callP2pUsage=rpc.declare({object:'zen.traffic',method:'getP2pUsage'});
const callRateHistory=rpc.declare({object:'zen.traffic',method:'getRealtimeHistory',params:['iface','start','end','limit'],reject:true});
const E=(tag,cls,val)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(val!=null){if(val instanceof Node)n.append(val);else if(Array.isArray(val))n.append(...val.filter(Boolean));else n.textContent=val;}return n;};
const NS='http://www.w3.org/2000/svg';
const S=(tag,attrs,text)=>{const n=document.createElementNS(NS,tag);for(const [k,v]of Object.entries(attrs))n.setAttribute(k,v);if(text!=null)n.textContent=text;return n;};
const format=n=>{let i=0;while(n>=1024&&i<4){n/=1024;i++;}return n.toFixed(i===0?0:i>2?2:1)+' '+['B','KB','MB','GB','TB'][i];};
const fmtRate=n=>{let v=Math.max(0,Number(n)||0),i=0;while(v>=1024&&i<3){v/=1024;i++;}return v.toFixed(i?(v>=100?0:1):0)+' '+['B/s','KB/s','MB/s','GB/s'][i];};
const fmtPkts=n=>{const v=Math.max(0,Math.round(Number(n)||0));return v>=1e4?(v/1e4).toFixed(v>=1e6?1:2)+' 万包':v.toLocaleString()+' 包';};
const compactNum=n=>n>=1e4?(n/1e4).toFixed(1)+' 万':Math.round(Number(n)||0).toLocaleString();
const colors=Array.from({length:8},(_,i)=>'var(--chart-series-'+(i+1)+')');

return baseclass.extend({async render(data){
  trafficStyle.inject();
  const status=data[0],facts=new Map(((data[1]&&data[1].dev)||[]).map(d=>[d.mac,d]));
  if(!status?.wan_daily)throw Error('当前流量服务不支持互联网历史，请更新服务。');
  const timeline=Object.create(deviceTimeline);
  const periodsModule=await L.require('view.zen.zen-share-periods');
  const [measured,rawP2p]=await Promise.all([callUsage(),callP2pUsage().catch(()=>null)]);
  const p2pData=rawP2p&&typeof rawP2p.json==='string'?JSON.parse(rawP2p.json):(rawP2p||{});
  const p2pDayMap=new Map(((p2pData&&p2pData.days)||[]).map(r=>[r.date,Math.max(0,Number(r.dropped)||0)]));
  const p2pDevDayMap=new Map(((p2pData&&p2pData.devices)||[]).map(d=>[d.mac,new Map((d.days||[]).map(r=>[r.date,Math.max(0,Number(r.dropped)||0)]))]));
  const records=await periodsModule.records(measured);
  const picker=await L.require('view.zen-traffic.date-picker');
  const selectUI=await L.require('view.zen.zen-select');
  const identity=await L.require('view.zen.zen-identity');
  await identity.load();
  const devLabel=mac=>{const fact=facts.get(mac);const host=records.names.get(mac)||fact?.host;return (host&&host!=='*')?host:identity.displayName(fact||{mac},mac);};

  const todayKey=records.today;
  const ledgerMap=new Map(records.network.days.map(day=>[day.date,{...day,p2p:p2pDayMap.get(day.date)||0}]));
  for(const [date,dropped] of p2pDayMap){if(!ledgerMap.has(date))ledgerMap.set(date,{date,upload:0,download:0,p2p:dropped});}
  const ledger=[...ledgerMap.values()].sort((a,b)=>a.date.localeCompare(b.date));
  if(!ledger.length)ledger.push({date:todayKey,upload:0,download:0,p2p:0});
  const allDeviceMacs=[...new Set([...records.devices.map(([mac])=>mac),...p2pDevDayMap.keys()])];
  const historyByMac=new Map(records.devices);
  const byDay=new Map(ledger.map(day=>{
   const devices=allDeviceMacs.map(mac=>{const history=historyByMac.get(mac)||{days:[]};const row=(history.days||[]).find(r=>r.date===day.date)||{};const p2p=p2pDevDayMap.get(mac)?.get(day.date)||0;return {key:mac,label:devLabel(mac),ip:facts.get(mac)?.ip4||'',upload:Math.max(0,Number(row.upload)||0),download:Math.max(0,Number(row.download)||0),p2p};});
   const sum=devices.reduce((s,d)=>({upload:s.upload+d.upload,download:s.download+d.download}),{upload:0,download:0});
   const missing={key:'unassigned',label:'未归属',ip:'',upload:Math.max(0,(Number(day.upload)||0)-sum.upload),download:Math.max(0,(Number(day.download)||0)-sum.download),p2p:0};
   if(missing.upload||missing.download)devices.push(missing);
   return [day.date,devices];
  }));
  const deviceOptions=allDeviceMacs.map(key=>({key,label:devLabel(key)}));
  for(const dayRow of ledger){const list=byDay.get(dayRow.date);dayRow.upload=list.reduce((s,r)=>s+r.upload,0);dayRow.download=list.reduce((s,r)=>s+r.download,0);dayRow.p2p=p2pDayMap.get(dayRow.date)||list.reduce((s,r)=>s+(r.p2p||0),0);}

  timeline.render(status);
  const earliestLedger=ledger.length?ledger[0].date:todayKey;
  const searchParams=new URLSearchParams(location.search);
  const requestedDevice=(searchParams.get('mac')||'').toLowerCase();
  const requestedTab=searchParams.get('tab');
  let period='week',periodOffset=0,expanded=false,selected=deviceOptions.some(d=>d.key===requestedDevice)?requestedDevice:'',day=todayKey,snapshot=[],lastDates=[];
  let customStart=todayKey,customEnd=todayKey,suppressTopDate=false;
  let activeTab=['overview','devices','apps','rates'].includes(requestedTab)?requestedTab:'overview';
  let trendGranularity=(location.hash==='#device-hourly')?'hourly':'daily';

  const root=E('div');root.id='za-workspace';root.classList.add('zen-traffic-page');
  const usage=E('section','za-usage-view');usage.id='za-usage';

  /* Row 1: Unified Global Filter Bar */
  const filters=E('section','za-page-header za-filterbar'),filterHead=E('div','za-filter-head'),filterControls=E('div','za-filter-controls');
  const deviceSelect=E('select');deviceSelect.setAttribute('aria-label','设备范围筛选');
  const allOpt=E('option','','全部设备（'+deviceOptions.length+' 台）');allOpt.value='';deviceSelect.append(allOpt);
  for(const d of deviceOptions){const o=E('option','',d.label);o.value=d.key;deviceSelect.append(o);}
  const globalDeviceWrap=E('div','za-global-device',deviceSelect);
  const clearDevBtn=E('button','za-clear-dev-btn','返回全网 ×');clearDevBtn.type='button';clearDevBtn.hidden=true;
  filterHead.append(E('h1','za-page-h1','流量分析'),globalDeviceWrap,clearDevBtn);

  const periods=E('div','zen-segmented zu-periods');periods.setAttribute('role','group');periods.setAttribute('aria-label','统计时间范围');
  const stepper=E('div','za-date-stepper');
  const prevPeriod=E('button','za-stepper-btn');prevPeriod.type='button';prevPeriod.textContent='‹';prevPeriod.setAttribute('aria-label','上一周期');
  const topRange=E('div','za-date-range');
  const nextPeriod=E('button','za-stepper-btn');nextPeriod.type='button';nextPeriod.textContent='›';nextPeriod.setAttribute('aria-label','下一周期');
  stepper.append(prevPeriod,topRange,nextPeriod);
  filterControls.append(periods,stepper);
  filters.append(filterHead,filterControls);

  /* Row 2: Compact 4-Card KPI Strip */
  const kpiStrip=E('div','za-kpi-4col');
  const mkKpiCard=(cls,titleText,badgeNode)=>{
   const card=E('div','za-ov-card za-kpi-card '+cls);
   const head=E('div','za-kpi-head'),titleEl=E('span','za-kpi-title',titleText);
   head.append(titleEl);if(badgeNode)head.append(badgeNode);
   const valEl=E('strong','za-kpi-val','—');
   const subEl=E('div','za-kpi-sub','—');
   const barEl=E('div','za-kpi-bar');
   card.append(head,valEl,subEl,barEl);
   return {card,titleEl,valEl,subEl,barEl};
  };
  const totalDaysBadge=E('span','za-ov-span-badge','—');
  const kpiTotal=mkKpiCard('is-total','周期总流量',totalDaysBadge);
  const kpiP2p=mkKpiCard('is-p2p','P2P / PCDN 拦截',E('span','za-ebpf-badge','eBPF'));
  const kpiDevices=mkKpiCard('is-devices','活跃设备',null);
  const kpiApps=mkKpiCard('is-apps','应用识别率',null);
  kpiStrip.append(kpiTotal.card,kpiP2p.card,kpiDevices.card,kpiApps.card);

  /* Row 3: 4-Tab Workspace Switcher */
  const tabBar=E('div','za-workspace-tabs');tabBar.setAttribute('role','tablist');tabBar.setAttribute('aria-label','流量分析视图');
  const devTabBadge=E('span','za-tab-count',String(deviceOptions.length));
  const tabDefs=[
   ['overview','总览与趋势'],
   ['devices','设备排行',devTabBadge],
   ['apps','应用与域名'],
   ['rates','速率回看']
  ];
  const tabButtons=new Map();

  /* Tab Panels */
  const tabOverview=E('section','za-tab-panel');tabOverview.id='za-panel-overview';tabOverview.setAttribute('role','tabpanel');
  const tabDevices=E('section','za-tab-panel');tabDevices.id='za-panel-devices';tabDevices.setAttribute('role','tabpanel');
  const tabApps=E('section','za-tab-panel');tabApps.id='za-panel-apps';tabApps.setAttribute('role','tabpanel');
  const tabRates=E('section','za-tab-panel');tabRates.id='za-panel-rates';tabRates.setAttribute('role','tabpanel');
  const tabPanels={overview:tabOverview,devices:tabDevices,apps:tabApps,rates:tabRates};

  /* Tab 1: Overview & Trend */
  const mainTrendCard=E('section','za-panel za-main-trend-card');
  const trendHead=E('div','za-main-trend-head'),trendTitleWrap=E('div','za-main-trend-title');
  const trendTitle=E('h2','','流量与 P2P 拦截趋势'),trendScopeBadge=E('span','za-ov-span-badge','—');
  const resetDayBtn=E('button','za-text-button za-reset-day-btn','返回多日趋势 ×');resetDayBtn.type='button';resetDayBtn.hidden=true;
  trendTitleWrap.append(trendTitle,trendScopeBadge,resetDayBtn);
  const trendLegend=E('div','za-chart-legend');
  const trendP2pLegend=E('span','za-p2p-legend','P2P 拦截');
  trendLegend.append(E('span','za-download','下载'),E('span','za-upload','上传'),trendP2pLegend);
  const granSwitch=E('div','za-gran-switch');granSwitch.setAttribute('role','group');granSwitch.setAttribute('aria-label','图表粒度');
  const granBtns=new Map();
  for(const [gKey,gLabel]of [['daily','按日趋势'],['hourly','按小时分布']]){
   const gb=E('button','',gLabel);gb.type='button';gb.setAttribute('aria-pressed',String(gKey===trendGranularity));
   gb.addEventListener('click',()=>{trendGranularity=gKey;syncTrendVisibility();});
   granBtns.set(gKey,gb);granSwitch.append(gb);
  }
  const trendHeadRight=E('div','za-main-trend-controls',granSwitch);
  trendHead.append(trendTitleWrap,trendLegend,trendHeadRight);

  const trendDailyWrap=E('div','za-trend-daily-wrap');
  const trend=E('div'),readout=E('div','za-chart-readout');readout.setAttribute('role','status');
  trendDailyWrap.append(trend,readout);

  const trendHourlyWrap=E('div','za-trend-hourly-wrap');trendHourlyWrap.id='device-hourly';trendHourlyWrap.tabIndex=-1;
  const date=timeline.date,endDate=timeline.endDate;date.max=todayKey;date.min=picker.shift(todayKey,-29);endDate.max=todayKey;endDate.min=date.min;
  trendHourlyWrap.append(timeline.body,timeline.notice);
  mainTrendCard.append(trendHead,trendDailyWrap,trendHourlyWrap);

  const topGrid=E('div','za-overview-top-grid');
  const topDevCard=E('section','za-panel za-top5-card');
  const topDevHead=E('div','za-ov-head'),topDevMore=E('button','za-text-button','查看全部 '+deviceOptions.length+' 台 →');topDevMore.type='button';
  topDevHead.append(E('h3','','设备用量 Top 5'),topDevMore);
  const topDevList=E('div','za-top5-list');
  topDevCard.append(topDevHead,topDevList);

  const topAppCard=E('section','za-panel za-top5-card');
  const topAppHead=E('div','za-ov-head'),topAppMore=E('button','za-text-button','查看应用与域名 →');topAppMore.type='button';
  topAppHead.append(E('h3','','热门应用 Top 5'),topAppMore);
  const topAppList=E('div','za-top5-list');
  topAppCard.append(topAppHead,topAppList);

  topGrid.append(topDevCard,topAppCard);
  tabOverview.append(mainTrendCard,topGrid);

  /* Tab 2: Devices Ranking + Daily Summary Grid */
  const devicePanel=E('section','za-panel'),devicesHead=E('div','za-section-head za-devices-head');
  const devCountMeta=E('span','za-meta',deviceOptions.length+' 台设备');
  devicesHead.append(E('h2','','设备用量排行'),devCountMeta);
  const deviceLayout=E('div','za-device-layout'),tableArea=E('div','za-table-area'),tableTools=E('div','za-table-tools'),search=E('input','za-search');
  search.type='search';search.placeholder='搜索设备、IP 或 MAC';search.setAttribute('aria-label','搜索统计设备');
  const sort=E('select');sort.setAttribute('aria-label','设备用量排序');for(const [value,label]of [['total','按总用量'],['upload','按上传用量'],['download','按下载用量'],['p2p','按 P2P 拦截']]){const o=E('option','',label);o.value=value;sort.append(o);}
  tableTools.append(search,sort);const tableHead=E('div','za-device-table-head');for(const text of ['设备','总量','占比','↑ 上传','↓ 下载','P2P 拦截',''])tableHead.append(E('span','',text));
  const rows=E('div'),listFooter=E('div','za-list-footer'),listCount=E('span'),more=E('button','za-text-button');more.type='button';more.setAttribute('aria-expanded','false');rows.id='za-device-list';more.setAttribute('aria-controls',rows.id);
  listFooter.append(listCount,more);
  tableArea.append(tableTools,tableHead,rows,listFooter);deviceLayout.append(tableArea);devicePanel.append(devicesHead,deviceLayout);
  const dailyPanel=E('section','za-panel za-daily-panel za-daily-wide');
  tabDevices.append(devicePanel,dailyPanel);

  /* Tab 3: Apps & Domains */
  const appPanel=E('section','za-panel za-app-panel');appPanel.append(timeline.appUsage);
  tabApps.append(appPanel);

  /* Tab 4: Rate History */
  const ratePanel=E('section','za-panel za-rate-card'),rateHead=E('div','za-section-head za-rate-head'),rateTitleBox=E('div'),rateMeta=E('div','za-detail-meta','WAN 速率趋势 · 保留最近 7 天'),ratePeriods=E('div','zen-segmented zu-periods');
  ratePeriods.setAttribute('role','group');ratePeriods.setAttribute('aria-label','速率回看时间范围');rateTitleBox.append(E('h2','','速率回看'),rateMeta);rateHead.append(rateTitleBox,ratePeriods);
  const rateSummary=E('div','zen-rt-summary has-p2p'),rateLegend=E('div','za-rate-legend'),rateLegendItems=E('div','za-rate-legend-items'),rateSourceToggle=E('div','za-rate-source-toggle');
  rateLegendItems.append(E('span','za-download','↓ 下载'),E('span','za-upload','↑ 上传'));
  rateSourceToggle.setAttribute('role','group');rateSourceToggle.setAttribute('aria-label','速率口径切换');rateSourceToggle.hidden=true;
  rateLegend.append(rateLegendItems,rateSourceToggle);
  const rateChartWrap=E('div','za-rate-chart-wrap'),rateReadout=E('div','zen-timeline-readout','正在加载速率历史…');rateReadout.setAttribute('role','status');
  ratePanel.append(rateHead,rateSummary,rateLegend,rateChartWrap,rateReadout);
  tabRates.append(ratePanel);

  usage.append(filters,kpiStrip,tabBar,tabOverview,tabDevices,tabApps,tabRates);

  /* Period Helpers */
  function shiftMonthYM(ym,delta){const [y,m]=ym.split('-').map(Number);const d=new Date(Date.UTC(y,m-1+delta,1,12));return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0');}
  function monthEndDate(ym){const [y,m]=ym.split('-').map(Number);return new Date(Date.UTC(y,m,0,12)).toISOString().slice(0,10);}
  function presetBounds(p,offset=periodOffset){
   if(p==='day'){const d=picker.shift(todayKey,-offset);const c=d<earliestLedger?earliestLedger:d;return [c,c];}
   if(p==='week'){const cur=periodsModule.startDate(todayKey,'week');const s=picker.shift(cur,-offset*7);const e=offset===0?todayKey:picker.shift(s,6);return [s<earliestLedger?earliestLedger:s,e>todayKey?todayKey:e];}
   if(p==='month'){const ym=shiftMonthYM(todayKey.slice(0,7),-offset);const s=ym+'-01';const e=offset===0?todayKey:monthEndDate(ym);return [s<earliestLedger?earliestLedger:s,e>todayKey?todayKey:e];}
   if(p==='all')return [earliestLedger,todayKey];
   return [customStart,customEnd];
  }
  const mkDateInput=value=>{const input=E('input');input.type='date';input.value=value;input.min=earliestLedger;input.max=todayKey;return input;};
  const topStartInput=mkDateInput(todayKey),topEndInput=mkDateInput(todayKey);
  const topStartCtrl=picker.create(topStartInput,{today:todayKey}),topEndCtrl=picker.create(topEndInput,{today:todayKey});
  topRange.append(topStartCtrl,E('span','za-date-sep','至'),topEndCtrl);
  function syncTopDates(s,e){
   suppressTopDate=true;
   try{
    if(topStartInput.value!==s){topStartInput.value=s;topStartInput.dispatchEvent(new Event('change'));}
    if(topEndInput.value!==e){topEndInput.value=e;topEndInput.dispatchEvent(new Event('change'));}
   }finally{suppressTopDate=false;}
  }
  [customStart,customEnd]=presetBounds(period,0);syncTopDates(customStart,customEnd);

  function range(){const [s,e]=presetBounds(period);const list=ledger.filter(d=>d.date>=s&&d.date<=e);return list.length?list:[{date:s,upload:0,download:0,p2p:0}];}

  function fillBar(container,segs){
   container.replaceChildren();
   for(const [w,bg]of segs){
    if(w<=0)continue;
    const i=E('i');i.style.width=Math.max(2,Math.min(100,w)).toFixed(1)+'%';i.style.background=bg;
    container.append(i);
   }
  }

  function drawBars(host,data,label,onSelect,targetReadout){
   const hasP2p=data.some(r=>(r.p2p||0)>0);
   trendP2pLegend.hidden=!hasP2p;
   const W=Math.max(320,host.clientWidth||920),H=226,left=52,right=hasP2p?52:12,top=28,bottom=188,plotH=bottom-top;
   const slot=(W-left-right)/Math.max(1,data.length);
   const max=Math.max(1,...data.map(r=>r.upload+r.download))*1.18;
   const maxP2p=hasP2p?Math.max(1,...data.map(r=>r.p2p||0))*1.18:1;
   let peakIdx=-1,peakVal=-1;
   data.forEach((r,idx)=>{const tot=r.upload+r.download;if(tot>peakVal){peakVal=tot;peakIdx=idx;}});
   const svg=S('svg',{viewBox:`0 0 ${W} ${H}`,class:'za-chart za-trend-svg',role:'group','aria-label':label});
   for(const fraction of [0,.5,1]){
    const y=bottom-fraction*plotH;
    svg.append(S('line',{x1:left,x2:W-right,y1:y,y2:y,class:'za-grid'}));
    svg.append(S('text',{x:left-8,y:y+3,'text-anchor':'end',class:'za-ax-tick'},format(max*fraction)));
    if(hasP2p){
     const pv=Math.round(maxP2p*fraction);
     const pt=pv>=1e4?(pv/1e4).toFixed(pv>=1e6?0:1)+'w':String(pv);
     svg.append(S('text',{x:W-right+8,y:y+3,'text-anchor':'start',class:'za-ax-tick za-p2p-tick'},pt));
    }
   }
   const shortLabel=r=>r.label||r.date.slice(5).replace('-','/');
   const shortPkts=n=>{const v=Math.max(0,Math.round(Number(n)||0));return v>=1e4?(v/1e4).toFixed(1)+'w':String(v);};
   const denseLabels=data.length<=10;
   data.forEach((r,i)=>{
    const paired=hasP2p;
    const singleW=Math.min(paired?26:40,slot*(paired?.26:.52));
    const pairGap=paired?Math.max(4,singleW*.24):0;
    const groupW=paired?singleW*2+pairGap:singleW;
    const xTraffic=left+slot*(i+.5)-groupW/2;
    const xP2p=xTraffic+singleW+pairGap;
    const dl=r.download/max*plotH,ul=r.upload/max*plotH,pk=hasP2p?(r.p2p||0)/maxP2p*plotH:0;
    const text=shortLabel(r),totBytes=r.upload+r.download;
    const value=text+' · ↓ '+format(r.download)+' · ↑ '+format(r.upload)+(r.p2p?' · P2P 拦截 '+r.p2p.toLocaleString()+' 包':'');
    const isDaySelected=date.value&&endDate.value&&date.value===endDate.value&&date.value===r.date;
    const g=S('g',{tabindex:0,role:'button','aria-label':value,class:'za-trend-group'+(isDaySelected?' is-selected':'')});
    g.append(S('rect',{x:left+slot*i+1,y:top-4,width:Math.max(8,slot-2),height:plotH+6,rx:6,class:'za-trend-hit'}));
    g.append(S('rect',{x:xTraffic,y:bottom-dl,width:singleW,height:dl,rx:2.5,class:'za-bar-download'}));
    g.append(S('rect',{x:xTraffic,y:bottom-dl-ul,width:singleW,height:ul,rx:2.5,class:'za-bar-upload'}));
    if(paired&&pk>0)g.append(S('rect',{x:xP2p,y:bottom-pk,width:singleW,height:pk,rx:2.5,class:'za-bar-p2p'}));
    if(denseLabels&&totBytes>0){
     if(i===peakIdx&&data.length>1){
      const labelTxt='峰值 '+format(totBytes);
      const pw=Math.max(58,labelTxt.length*6.8);
      const py=Math.max(2,bottom-dl-ul-20);
      g.append(S('rect',{x:xTraffic+singleW/2-pw/2,y:py,width:pw,height:15,rx:7.5,class:'za-peak-pill'}));
      g.append(S('text',{x:xTraffic+singleW/2,y:py+10.5,'text-anchor':'middle',class:'za-peak-text'},labelTxt));
     }else{
      g.append(S('text',{x:xTraffic+singleW/2,y:Math.max(12,bottom-dl-ul-5),'text-anchor':'middle',class:'za-bar-val'},format(totBytes)));
     }
     if(paired&&r.p2p>0){
      g.append(S('text',{x:xP2p+singleW/2,y:Math.max(12,bottom-pk-5),'text-anchor':'middle',class:'za-bar-val za-p2p-val'},shortPkts(r.p2p)));
     }
    }
    g.append(S('title',{},value));
    for(const name of ['pointerenter','focus'])g.addEventListener(name,()=>targetReadout.textContent=value);
    g.addEventListener('click',()=>{targetReadout.textContent=value;onSelect?.(r);});
    g.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();targetReadout.textContent=value;onSelect?.(r);}});
    svg.append(g);
    const stride=Math.max(1,Math.ceil(data.length/9));
    if((i%stride===0&&(i===0||data.length-1-i>=stride/2))||i===data.length-1){
     svg.append(S('text',{x:left+slot*(i+.5),y:204,'text-anchor':'middle',class:'za-ax-day'+(i===peakIdx&&data.length>1?' is-peak':'')},text));
     if(denseLabels&&r.date===todayKey){
      svg.append(S('text',{x:left+slot*(i+.5),y:217,'text-anchor':'middle',class:'za-ax-sub'},'今日'));
     }else if(denseLabels&&i===peakIdx&&data.length>1){
      svg.append(S('text',{x:left+slot*(i+.5),y:217,'text-anchor':'middle',class:'za-ax-sub is-peak'},'峰值日'));
     }
    }
   });
   host.replaceChildren(svg);
  }

  let timelineKey='',lastHourlyW=0;
  function syncTimeline(){
   const targetMac=selected||'';
   const key=targetMac+'|'+date.value+'|'+(endDate?.value||date.value);
   if(key!==timelineKey){timelineKey=key;timeline.select(targetMac);}
  }

  function syncTrendVisibility(){
   const singleDayPeriod=lastDates.length<=1;
   const showHourly=singleDayPeriod||trendGranularity==='hourly';
   for(const [k,gb]of granBtns){
    gb.setAttribute('aria-pressed',String(showHourly?k==='hourly':k==='daily'));
    if(k==='daily')gb.hidden=singleDayPeriod;
   }
   trendDailyWrap.hidden=showHourly;
   trendHourlyWrap.hidden=!showHourly;
   trendLegend.hidden=showHourly;
   const [boundStart,boundEnd]=presetBounds(period,periodOffset);
   const isDrilledSingle=!singleDayPeriod&&date.value&&endDate.value&&date.value===endDate.value;
   resetDayBtn.hidden=!isDrilledSingle;
   if(showHourly){
    trendScopeBadge.textContent=(date.value===endDate.value?date.value:(date.value.slice(5)+' 至 '+endDate.value.slice(5)))+(isDrilledSingle?' · 单日每小时':' · 24h 分布');
    if(activeTab==='overview'){
     requestAnimationFrame(()=>{
      const w=timeline.body.clientWidth;
      if(w>0&&w!==lastHourlyW){lastHourlyW=w;timeline.query();}
     });
    }
   }else{
    trendScopeBadge.textContent=boundStart.slice(5)+' 至 '+boundEnd.slice(5)+' · 按日汇总';
    if(activeTab==='overview')requestAnimationFrame(()=>refreshTrendBars(lastDates));
   }
  }

  function refreshTrendBars(dates){
   drawBars(trend,dates,'互联网每日用量',r=>{
    if(!r?.date)return;
    day=r.date;
    timeline.setRange(r.date,r.date);
    timelineKey=(selected||'')+'|'+date.value+'|'+endDate.value;
    trendGranularity='hourly';
    syncTrendVisibility();
   },readout);
  }

  function drillIntoDay(rDate){
   day=rDate;
   timeline.setRange(rDate,rDate);
   timelineKey=(selected||'')+'|'+date.value+'|'+endDate.value;
   trendGranularity='hourly';
   switchTab('overview');
  }

  resetDayBtn.addEventListener('click',()=>{
   const [boundStart,boundEnd]=presetBounds(period,periodOffset);
   timeline.setRange(boundStart,boundEnd);
   timelineKey=(selected||'')+'|'+date.value+'|'+endDate.value;
   trendGranularity='daily';
   syncTrendVisibility();
   drawDailySummary(lastDates,'');
  });

  function renderTop5Devices(allSumBytes){
   const sorted=[...snapshot].filter(d=>d.upload+d.download>0).sort((a,b)=>(b.upload+b.download)-(a.upload+a.download));
   const top=sorted.slice(0,5);
   const maxBytes=Math.max(1,...top.map(d=>d.upload+d.download));
   topDevList.replaceChildren();
   if(!top.length){
    topDevList.append(E('p','za-meta','当前筛选范围内暂无设备流量'));
    return;
   }
   top.forEach((d,idx)=>{
    const tot=d.upload+d.download;
    const rowColor=d.key==='unassigned'?'var(--chart-unassigned)':colors[idx%colors.length];
    const row=E('button','za-top5-row'+(selected===d.key?' is-selected':''));row.type='button';row.disabled=d.key==='unassigned';row.dataset.mac=d.key;
    const left=E('div','za-top5-left');
    const titleLine=E('div','za-top5-name');
    const dot=E('i');dot.style.background=rowColor;
    titleLine.append(dot,E('strong','',d.label),d.ip?E('span','za-top5-sub',d.ip):'');
    const bar=E('div','za-top5-bar');const fill=E('i');fill.style.width=Math.max(3,Math.min(100,tot/maxBytes*100)).toFixed(1)+'%';fill.style.background=rowColor;bar.append(fill);
    left.append(titleLine,bar);
    const right=E('div','za-top5-right');
    if(d.p2p>0)right.append(E('span','za-top5-p2p-pill',fmtPkts(d.p2p)));
    const pctText=allSumBytes>0?(tot/allSumBytes*100).toFixed(1)+'%':'';
    right.append(E('strong','',format(tot)),pctText?E('small','',pctText):'');
    row.append(left,right);
    if(!row.disabled)row.addEventListener('click',()=>selectDevice(d.key));
    topDevList.append(row);
   });
  }

  function updateAppSummary(summary){
   if(!summary||!summary.available){
    kpiApps.valEl.textContent='—';
    kpiApps.subEl.textContent='暂无应用识别统计';
    fillBar(kpiApps.barEl,[]);
    topAppList.replaceChildren(E('p','za-meta','当前时段暂无应用识别记录'));
    return;
   }
   const cov=Math.max(0,Math.min(100,Number(summary.coverage)||0));
   kpiApps.valEl.textContent=cov.toFixed(1)+'%';
   kpiApps.subEl.textContent='已识别 '+format(summary.identifiedBytes||0)+' · '+(summary.appCount||0)+' 项应用';
   fillBar(kpiApps.barEl,[[cov,'var(--accent,#2563eb)'],[Math.max(0,100-cov),'var(--progress-track,#eef1f6)']]);
   topAppList.replaceChildren();
   const list=Array.isArray(summary.topApps)?summary.topApps:[];
   if(!list.length){
    topAppList.append(E('p','za-meta','当前时段暂无已识别应用'));
    return;
   }
   const maxTot=Math.max(1,...list.map(a=>a.total));
   for(const app of list.slice(0,5)){
    const row=E('button','za-top5-row za-top5-app');row.type='button';
    const icon=app.iconNode?.();
    const badge=icon
     ?E('div','za-top5-icon',icon)
     :E('div','za-top5-icon zen-domain-avatar',app.initial||'?');
    if(!icon)badge.dataset.tone=app.tone||'a';
    const left=E('div','za-top5-left');
    const nameLine=E('div','za-top5-name');
    nameLine.append(E('strong','',app.label));
    const bar=E('div','za-top5-bar');const fill=E('i');fill.style.width=Math.max(3,Math.min(100,app.total/maxTot*100)).toFixed(1)+'%';fill.style.background='var(--accent,#2563eb)';bar.append(fill);
    left.append(nameLine,bar);
    const right=E('div','za-top5-right');
    right.append(E('strong','',format(app.total)),E('small','',app.share>=0.1?app.share.toFixed(1)+'%':'<0.1%'));
    row.append(badge,left,right);
    row.addEventListener('click',()=>switchTab('apps'));
    topAppList.append(row);
   }
  }
  timeline.apps.onData=updateAppSummary;

  function drawDailySummary(dates,activeDay){
   const head=E('div','za-ov-head');
   head.append(E('h2','','每日明细摘要'),E('span','za-meta','点击日期进入当天每小时分析'));
   let peakDate='',peakTot=-1;
   for(const r of dates){const tot=r.upload+r.download;if(tot>peakTot){peakTot=tot;peakDate=r.date;}}
   const safeMax=Math.max(1,peakTot);
   const list=E('div','za-daily-grid');
   for(const r of [...dates].reverse()){
    const tot=r.upload+r.download;
    const isPeak=dates.length>1&&r.date===peakDate&&tot>0;
    const row=E('button','za-daily-row'+(activeDay===r.date?' is-active':''));row.type='button';
    const topLine=E('div','za-daily-top');
    const dateBox=E('span','za-daily-date');dateBox.append(E('strong','',r.date.slice(5).replace('-','/')));
    if(r.date===todayKey)dateBox.append(E('span','za-daily-badge is-today','今日'));
    if(isPeak)dateBox.append(E('span','za-daily-badge is-peak','峰值'));
    topLine.append(dateBox,E('strong','za-daily-tot'+(isPeak?' is-peak':''),format(tot)));
    const metaLine=E('div','za-daily-meta');
    metaLine.append(
     E('span','','↓ '+format(r.download)+' · ↑ '+format(r.upload)),
     E('span','za-daily-p2p'+(r.p2p>0?' is-nonzero':''),r.p2p>0?'P2P 拦截 '+fmtPkts(r.p2p):'无 P2P 拦截')
    );
    const bar=E('div','za-daily-bar'),fill=E('i');fill.style.width=(tot>0?Math.max(3,Math.min(100,tot/safeMax*100)).toFixed(1):'0')+'%';bar.append(fill);
    row.append(topLine,metaLine,bar);
    row.addEventListener('click',()=>drillIntoDay(r.date));
    list.append(row);
   }
   dailyPanel.replaceChildren(head,list);
  }

  function renderRows(){
   const query=search.value.trim().toLowerCase(),key=sort.value||'total';
   const all=snapshot.filter(d=>(d.label+' '+d.ip+' '+d.key).toLowerCase().includes(query))
    .sort((a,b)=>(key==='total'?b.upload+b.download-a.upload-a.download:key==='p2p'?(b.p2p||0)-(a.p2p||0)||(b.upload+b.download-a.upload-a.download):b[key]-a[key]));
   const shown=expanded?all:all.slice(0,10);rows.replaceChildren();
   const grandBytes=Math.max(1,snapshot.reduce((s,d)=>s+d.upload+d.download,0));
   const maxRowTot=Math.max(1,...all.map(d=>d.upload+d.download));
   for(const [index,d] of shown.entries()){
    const row=E('button','za-device-row'+(selected===d.key?' is-selected':''));row.type='button';row.dataset.mac=d.key;
    const name=E('span','za-device-name'),swatch=E('i','za-swatch'),identity=E('span','za-device-id');
    const rowColor=d.key==='unassigned'?'var(--chart-unassigned)':colors[index%colors.length];swatch.style.background=rowColor;
    const totBytes=d.upload+d.download;
    const bar=E('span','za-row-bar'),barFill=E('i');barFill.style.width=totBytes>0?Math.max(3,Math.min(100,totBytes/maxRowTot*100)).toFixed(1)+'%':'0%';barFill.style.background=rowColor;bar.append(barFill);
    identity.append(E('strong','',d.label),E('small','',d.ip||d.key),bar);name.append(swatch,identity);
    const pct=totBytes/grandBytes*100;
    row.append(
     name,
     E('span','za-device-amount zc-total',format(totBytes)),
     E('span','za-device-amount',totBytes>0?(pct>=0.1?pct.toFixed(1)+'%':'<0.1%'):'—'),
     E('span','za-device-amount za-upload',format(d.upload)),
     E('span','za-device-amount za-download',format(d.download)),
     E('span','za-device-amount za-p2p'+(d.p2p>0?' is-nonzero':''),d.p2p>0?fmtPkts(d.p2p):'—'),
     E('span','za-row-arrow',d.key==='unassigned'?'—':selected===d.key?'●':'›')
    );
    row.disabled=d.key==='unassigned';row.setAttribute('aria-label',d.key==='unassigned'?d.label:d.label+' · 查看详情');
    row.addEventListener('click',()=>{selectDevice(d.key);switchTab('overview');});
    rows.append(row);
   }
   if(!all.length)rows.append(E('p','za-meta','没有匹配的设备'));
   const activeDevCount=all.filter(d=>d.key!=='unassigned').length;
   listCount.textContent=activeDevCount+' 台设备';more.hidden=all.length<=10;more.textContent=expanded?'收起':'查看全部 '+all.length+' 台';more.setAttribute('aria-expanded',String(expanded));
  }

  function selectDevice(key){
   if(key==='unassigned')return;
   selected=selected===key?'':key;
   deviceSelect.value=selected;deviceSelect.zenPicker?.sync();
   clearDevBtn.hidden=!selected;
   refresh(false);
  }

  function switchTab(name,focusBtn=false){
   if(!tabPanels[name])name='overview';
   activeTab=name;
   for(const [key,panel]of Object.entries(tabPanels))panel.hidden=key!==name;
   for(const [key,btn]of tabButtons){
    const isSel=key===name;
    btn.setAttribute('aria-selected',String(isSel));
    btn.tabIndex=isSel?0:-1;
    if(isSel&&focusBtn)btn.focus();
   }
   const url=new URL(location.href);
   if(name==='overview')url.searchParams.delete('tab');else url.searchParams.set('tab',name);
   history.replaceState(null,'',url);
   requestAnimationFrame(()=>{
    if(name==='overview')syncTrendVisibility();
    else if(name==='apps')timeline.apps?.resume?.();
    else if(name==='rates')renderRateCard();
   });
  }

  for(const [i,[tKey,tLabel,badge]]of tabDefs.entries()){
   const btn=E('button','za-workspace-tab');btn.type='button';btn.id='za-tab-'+tKey;btn.setAttribute('role','tab');btn.setAttribute('aria-controls',tabPanels[tKey].id);
   btn.append(document.createTextNode(tLabel));if(badge)btn.append(badge);
   btn.addEventListener('click',()=>switchTab(tKey));
   btn.addEventListener('keydown',ev=>{
    const order=tabDefs.map(d=>d[0]);
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key))return;
    ev.preventDefault();
    const nextIdx=ev.key==='Home'?0:ev.key==='End'?order.length-1:(i+(ev.key==='ArrowLeft'?-1:1)+order.length)%order.length;
    switchTab(order[nextIdx],true);
   });
   tabButtons.set(tKey,btn);tabBar.append(btn);
  }

  function refresh(syncRight=false){
   const dates=range();if(!dates.length)dates.push({date:todayKey,upload:0,download:0,p2p:0});
   lastDates=dates;
   const sums=new Map();
   for(const d of dates){
    for(const row of byDay.get(d.date)||deviceOptions.map(o=>({...o,ip:facts.get(o.key)?.ip4||'',upload:0,download:0,p2p:0}))){
     const sum=sums.get(row.key)||{...row,upload:0,download:0,p2p:0};
     sum.upload+=row.upload;sum.download+=row.download;sum.p2p+=(row.p2p||0);sums.set(row.key,sum);
    }
   }
   snapshot=[...sums.values()];
   const allTotals=snapshot.reduce((acc,d)=>({upload:acc.upload+d.upload,download:acc.download+d.download,p2p:acc.p2p+(d.p2p||0)}),{upload:0,download:0,p2p:0});
   const allSumBytes=allTotals.download+allTotals.upload;
   const activeDevRow=selected?snapshot.find(d=>d.key===selected):null;
   const shownTotals=activeDevRow?{upload:activeDevRow.upload,download:activeDevRow.download,p2p:activeDevRow.p2p}:allTotals;
   const shownSumBytes=shownTotals.download+shownTotals.upload;
   const [boundStart,boundEnd]=presetBounds(period,periodOffset);syncTopDates(boundStart,boundEnd);
   prevPeriod.disabled=period==='all'||boundStart<=earliestLedger;
   nextPeriod.disabled=period==='all'||(period==='custom'?boundEnd>=todayKey:periodOffset===0);
   clearDevBtn.hidden=!selected;

   /* KPI 1: Period Total */
   totalDaysBadge.textContent=dates.length===1?'单日':dates.length+' 天';
   kpiTotal.valEl.textContent=format(shownSumBytes);
   kpiTotal.subEl.textContent='↓ '+format(shownTotals.download)+' · ↑ '+format(shownTotals.upload);
   fillBar(kpiTotal.barEl,shownSumBytes>0?[[shownTotals.download/shownSumBytes*100,'var(--dl,#16a34a)'],[shownTotals.upload/shownSumBytes*100,'var(--ul,#4f46e5)']]:[]);

   /* KPI 2: P2P Blocked */
   let dropped=0,bypassed=0,hitCount=0;
   if(activeDevRow){
    const dObj=(p2pData?.devices||[]).find(x=>x.mac===activeDevRow.key);
    if(period==='all'&&dObj?.total){dropped=Number(dObj.total.dropped)||0;bypassed=Number(dObj.total.bypassed)||0;}
    else for(const r of (dObj?.days||[]))if(r.date>=boundStart&&r.date<=boundEnd){dropped+=Number(r.dropped)||0;bypassed+=Number(r.bypassed)||0;}
    if(!dropped)dropped=activeDevRow.p2p||0;
    hitCount=dropped>0?1:0;
   }else{
    if(period==='all'&&p2pData?.total){dropped=Number(p2pData.total.dropped)||0;bypassed=Number(p2pData.total.bypassed)||0;}
    else for(const r of (p2pData?.days||[]))if(r.date>=boundStart&&r.date<=boundEnd){dropped+=Number(r.dropped)||0;bypassed+=Number(r.bypassed)||0;}
    if(!dropped)dropped=allTotals.p2p;
    for(const d of (p2pData?.devices||[])){
     let v=0;
     if(period==='all'&&d.total)v=Number(d.total.dropped)||0;
     else for(const r of (d.days||[]))if(r.date>=boundStart&&r.date<=boundEnd)v+=Number(r.dropped)||0;
     if(v>0)hitCount++;
    }
   }
   kpiP2p.valEl.textContent=fmtPkts(dropped);
   kpiP2p.subEl.textContent=(selected?(dropped>0?'已启用拦截':'无拦截记录'):('命中 '+hitCount+' 台'))+' · 放行 '+compactNum(bypassed);
   fillBar(kpiP2p.barEl,dropped>0?[[Math.min(100,Math.max(12,dropped/(dropped+bypassed)*100)),'var(--chart-p2p-blocked,#dc2626)']]:[]);

   /* KPI 3: Active Devices / Device Share */
   const rankedDevs=[...snapshot].filter(d=>d.upload+d.download>0).sort((a,b)=>(b.upload+b.download)-(a.upload+a.download));
   const topDev=rankedDevs[0];
   if(activeDevRow){
    const share=allSumBytes>0?shownSumBytes/allSumBytes*100:0;
    const rankIdx=rankedDevs.findIndex(d=>d.key===activeDevRow.key);
    kpiDevices.titleEl.textContent='当前设备占比';
    kpiDevices.valEl.textContent=share.toFixed(1)+'%';
    kpiDevices.subEl.textContent='全网排名 #'+(rankIdx>=0?rankIdx+1:'—')+' · 共 '+rankedDevs.length+' 台活跃';
    fillBar(kpiDevices.barEl,[[share,'var(--accent,#0071e3)']]);
   }else{
    const topPct=allSumBytes>0&&topDev?(topDev.upload+topDev.download)/allSumBytes*100:0;
    kpiDevices.titleEl.textContent='活跃设备';
    kpiDevices.valEl.textContent=rankedDevs.length+' 台';
    kpiDevices.subEl.textContent=topDev?('最高 '+topDev.label+' · '+topPct.toFixed(1)+'%'):'当前时段无活跃流量';
    fillBar(kpiDevices.barEl,[[topPct,'var(--accent,#0071e3)']]);
   }

   /* Trend Chart: device-scoped daily series if a device is selected */
   const chartDates=activeDevRow
    ?dates.map(d=>{
       const row=(byDay.get(d.date)||[]).find(x=>x.key===activeDevRow.key);
       return {date:d.date,upload:row?row.upload:0,download:row?row.download:0,p2p:row?row.p2p:0};
      })
    :dates;
   lastDates=chartDates;

   if(syncRight){timeline.setRange(boundStart,boundEnd);timelineKey=(selected||'')+'|'+date.value+'|'+endDate.value;}
   const singleFilterDay=date.value&&endDate.value&&date.value===endDate.value&&chartDates.some(d=>d.date===date.value)?date.value:'';
   if(chartDates.length>1)refreshTrendBars(chartDates);
   drawDailySummary(chartDates,singleFilterDay);
   dailyPanel.hidden=chartDates.length===1;
   renderTop5Devices(allSumBytes);
   renderRows();
   syncTimeline();
   syncTrendVisibility();
  }

  function shiftCustomRange(dir){
   const sDate=picker.parse(customStart),eDate=picker.parse(customEnd);if(!sDate||!eDate)return;
   const span=Math.max(1,Math.round((eDate-sDate)/86400000)+1);
   if(dir<0){let e=picker.shift(customStart,-1);if(!e||e<earliestLedger)e=earliestLedger;let s=picker.shift(e,-(span-1));if(!s||s<earliestLedger)s=earliestLedger;customStart=s;customEnd=e;}
   else{let s=picker.shift(customEnd,1);if(!s||s>todayKey)s=todayKey;let e=picker.shift(s,span-1);if(!e||e>todayKey)e=todayKey;customStart=s;customEnd=e;}
  }

  for(const [value,label]of [['day','今日'],['week','本周'],['month','本月'],['all','全部']]){
   const b=E('button','',label);b.type='button';b.dataset.period=value;b.setAttribute('aria-pressed',String(value===period));
   b.addEventListener('click',()=>{period=value;periodOffset=0;expanded=false;for(const btn of periods.children)btn.setAttribute('aria-pressed',String(btn===b));refresh(true);});
   periods.append(b);
  }
  prevPeriod.addEventListener('click',()=>{if(period==='all')return;if(period==='custom')shiftCustomRange(-1);else periodOffset++;expanded=false;refresh(true);});
  nextPeriod.addEventListener('click',()=>{if(period==='all')return;if(period==='custom'){if(customEnd>=todayKey)return;shiftCustomRange(1);}else{if(periodOffset<=0)return;periodOffset--;}expanded=false;refresh(true);});
  const onTopDateChange=which=>{
   if(suppressTopDate)return;let s=topStartInput.value,e=topEndInput.value;if(!s||!e)return;
   if(s<earliestLedger)s=earliestLedger;if(e>todayKey)e=todayKey;if(s>e){if(which==='start')e=s;else s=e;}
   customStart=s;customEnd=e;period='custom';periodOffset=0;expanded=false;
   for(const btn of periods.children)btn.setAttribute('aria-pressed','false');
   refresh(true);
  };
  topStartInput.addEventListener('change',()=>onTopDateChange('start'));topEndInput.addEventListener('change',()=>onTopDateChange('end'));
  search.addEventListener('input',()=>{expanded=false;renderRows();});sort.addEventListener('change',renderRows);more.addEventListener('click',()=>{expanded=!expanded;renderRows();});
  clearDevBtn.addEventListener('click',()=>selectDevice(''));
  deviceSelect.addEventListener('change',()=>{selected=deviceSelect.value;clearDevBtn.hidden=!selected;refresh(false);});
  topDevMore.addEventListener('click',()=>switchTab('devices'));
  topAppMore.addEventListener('click',()=>switchTab('apps'));
  timeline.onRangeChange=()=>{timelineKey=(selected||'')+'|'+date.value+'|'+endDate.value;};

  /* Rate History Controls & Chart */
  let ratePreset='sync',rateSource='device',rateReq=0,rateData=null,rateIface='',tlState=null,rateHoverSync=null;
  const localDayStart=str=>{const [y,m,d]=str.split('-').map(Number);return Math.floor(new Date(y,m-1,d,0,0,0,0).getTime()/1000);};
  const ratePeriodBtns=[];
  for(const [val,label]of [['sync','随筛选'],[3600,'1 小时'],[21600,'6 小时'],[86400,'24 小时'],[604800,'7 天']]){
   const b=E('button','',label);b.type='button';b.setAttribute('aria-pressed',String(val===ratePreset));
   if(val==='sync')b.title='跟随页面筛选与选中设备联动';
   b.addEventListener('click',()=>{ratePreset=val;syncRateButtons();syncRateHistory();});
   ratePeriodBtns.push([val,b]);ratePeriods.append(b);
  }
  const sourceBtns=[];
  for(const [val,label]of [['device','设备均速'],['wan','WAN 5s']]){
   const b=E('button','',label);b.type='button';b.setAttribute('aria-pressed',String(val===rateSource));
   b.addEventListener('click',()=>{rateSource=val;ratePreset='sync';syncRateButtons();syncRateHistory();});
   sourceBtns.push([val,b]);rateSourceToggle.append(b);
  }
  function syncRateButtons(){
   for(const [val,b]of ratePeriodBtns)b.setAttribute('aria-pressed',String(val===ratePreset));
   const hasDevice=!!deviceOptions.find(d=>d.key===selected);
   rateSourceToggle.hidden=!hasDevice||ratePreset!=='sync';
   for(const [val,b]of sourceBtns)b.setAttribute('aria-pressed',String(val===rateSource));
  }
  function buildHourlyRateData(tl,deviceObj,reasonNote){
   const daySpan=Math.max(1,tl.days?.length||1);
   const samples=(tl.rows||[]).map((row,idx)=>({
    time:row.time+1800,barStart:row.time,hourIdx:idx,label:row.label,available:!!row.available,
    download:row.available?Math.round(row.download/(3600*daySpan)):0,
    upload:row.available?Math.round(row.upload/(3600*daySpan)):0
   }));
   const start=samples.length?samples[0].barStart:0,end=samples.length?samples[samples.length-1].barStart+3600:3600;
   const spanText=tl.isMultiDay?(tl.startStr.slice(5)+' 至 '+tl.endStr.slice(5)+' 日均分时速率'):(tl.startStr+' 分时均速');
   const prefix=deviceObj?deviceObj.label+' · ':'整机汇总 · ';
   return {kind:'hourly',start,end,step:3600,canPin:!tl.isMultiDay,pinnedIdx:tl.pinned?.index??null,subtitle:prefix+spanText+(reasonNote?' · '+reasonNote:' · 由每小时流量折算'),samples};
  }
  function renderRateCard(){
   if(!rateData)return;
   syncRateButtons();
   const isHourly=rateData.kind==='hourly';
   const samples=(rateData.samples||[]).filter(s=>Number.isFinite(Number(s.time)));
   const valid=samples.filter(s=>s.available!==false);
   rateMeta.textContent=rateData.subtitle||'WAN 速率趋势';
   const maxDl=valid.length?Math.max(...valid.map(s=>Number(s.download)||0)):0;
   const maxUl=valid.length?Math.max(...valid.map(s=>Number(s.upload)||0)):0;
   const avgDl=valid.length?valid.reduce((sum,s)=>sum+(Number(s.download)||0),0)/valid.length:0;
   const avgUl=valid.length?valid.reduce((sum,s)=>sum+(Number(s.upload)||0),0)/valid.length:0;
   const mkCell=(label,val,cls)=>{const cell=E('div');cell.append(E('span','',label),E('strong',cls,val));return cell;};
   rateSummary.replaceChildren(
    mkCell(isHourly?'峰值下载均速':'峰值下载',fmtRate(maxDl),'za-download'),
    mkCell(isHourly?'峰值上传均速':'峰值上传',fmtRate(maxUl),'za-upload'),
    mkCell(isHourly?'时段平均下载':'平均下载',fmtRate(avgDl),''),
    mkCell(isHourly?'时段平均上传':'平均上传',fmtRate(avgUl),'')
   );
   rateChartWrap.replaceChildren();rateHoverSync=null;
   if(!samples.length){rateChartWrap.append(E('p','za-meta','暂无该时段速率采样，服务运行后每 5 秒自动记录。'));rateReadout.textContent='暂无速率采样';return;}
   const W=Math.max(300,rateChartWrap.clientWidth||860),H=235,padL=4,padR=4,padT=14,padB=22,iw=W-padL-padR,ih=H-padT-padB;
   const t0=Number.isFinite(Number(rateData.start))?Number(rateData.start):Number(samples[0].time);
   const t1=Number.isFinite(Number(rateData.end))?Number(rateData.end):Number(samples[samples.length-1].time);
   const span=Math.max(1,t1-t0),yMax=Math.max(1024,maxDl,maxUl)*1.12;
   const xOf=t=>padL+((Number(t)-t0)/span)*iw,yOf=v=>padT+ih-(Math.min(yMax,Math.max(0,Number(v)||0))/yMax)*ih;
   const svgEl=S('svg',{viewBox:`0 0 ${W} ${H}`,class:'za-rate-svg',role:'img','aria-label':'历史速率曲线'});
   for(const frac of [0,.5,1]){const gy=padT+ih*(1-frac);svgEl.append(S('line',{x1:padL,x2:W-padR,y1:gy,y2:gy,class:'za-grid'}));}
   svgEl.append(S('text',{x:padL+2,y:padT+10,'text-anchor':'start'},fmtRate(yMax)));
   const hoverBand=S('rect',{y:padT,height:ih,rx:3,fill:'var(--accent)','fill-opacity':'.09',visibility:'hidden'});svgEl.append(hoverBand);
   const stepSec=Number(rateData.step)||5,gapThreshold=isHourly?7200:Math.max(60,stepSec*3),plotList=isHourly?valid:samples;
   for(const [key,stroke,areaAlpha]of [['download','var(--dl,#2563eb)',0.14],['upload','var(--ul,#f97316)',0.10]]){
    let seg=[];
    const flush=()=>{
     if(seg.length===1){svgEl.append(S('circle',{cx:xOf(seg[0].time).toFixed(1),cy:yOf(seg[0][key]).toFixed(1),r:3,fill:stroke}));seg=[];return;}
     if(seg.length<2){seg=[];return;}
     const linePts=seg.map(s=>xOf(s.time).toFixed(1)+','+yOf(s[key]).toFixed(1));
     const areaPath=`M${xOf(seg[0].time).toFixed(1)},${(padT+ih).toFixed(1)} L${linePts.join(' L')} L${xOf(seg[seg.length-1].time).toFixed(1)},${(padT+ih).toFixed(1)} Z`;
     svgEl.append(S('path',{d:areaPath,fill:stroke,'fill-opacity':areaAlpha}),S('polyline',{points:linePts.join(' '),fill:'none',stroke,'stroke-width':2,'stroke-linejoin':'round','stroke-linecap':'round'}));
     seg=[];
    };
    plotList.forEach((s,i)=>{if(i&&Number(s.time)-Number(plotList[i-1].time)>gapThreshold)flush();seg.push(s);});
    flush();
   }
   if(isHourly&&rateData.pinnedIdx!=null&&samples[rateData.pinnedIdx]?.available){
    const ps=samples[rateData.pinnedIdx],px=xOf(ps.time);
    svgEl.append(S('line',{x1:px.toFixed(1),x2:px.toFixed(1),y1:padT,y2:padT+ih,stroke:'var(--accent)','stroke-opacity':'.55','stroke-dasharray':'3 3'}));
    svgEl.append(S('circle',{cx:px.toFixed(1),cy:yOf(ps.download).toFixed(1),r:4.5,fill:'var(--dl,#2563eb)',stroke:'var(--bg-panel,#fff)','stroke-width':1.5}));
    svgEl.append(S('circle',{cx:px.toFixed(1),cy:yOf(ps.upload).toFixed(1),r:4.5,fill:'var(--ul,#f97316)',stroke:'var(--bg-panel,#fff)','stroke-width':1.5}));
   }
   const fmtTick=t=>{const d=new Date(t*1000);if(isHourly)return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;return span>86400?`${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`:`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;};
   svgEl.append(S('text',{x:padL,y:H-4,'text-anchor':'start'},fmtTick(t0)),S('text',{x:padL+iw/2,y:H-4,'text-anchor':'middle'},fmtTick(t0+span/2)),S('text',{x:W-padR,y:H-4,'text-anchor':'end'},fmtTick(t1)));
   const cross=S('line',{y1:padT,y2:padT+ih,stroke:'var(--text-secondary)','stroke-opacity':'.45','stroke-dasharray':'3 3',visibility:'hidden'});
   const dotDl=S('circle',{r:3.5,fill:'var(--dl,#2563eb)',stroke:'var(--bg-panel,#fff)','stroke-width':1.5,visibility:'hidden'});
   const dotUl=S('circle',{r:3.5,fill:'var(--ul,#f97316)',stroke:'var(--bg-panel,#fff)','stroke-width':1.5,visibility:'hidden'});
   const hit=S('rect',{x:padL,y:padT,width:iw,height:ih,fill:'transparent',style:isHourly&&rateData.canPin?'cursor:pointer':''});
   svgEl.append(cross,dotDl,dotUl,hit);
   const defaultSample=isHourly&&rateData.pinnedIdx!=null&&samples[rateData.pinnedIdx]?samples[rateData.pinnedIdx]:(valid.at(-1)||samples.at(-1));
   const showSample=(s,showCross)=>{
    const prefixLabel=isHourly?((s.label||'')+(s.available===false?'（暂无记录）':' · 均速')):(()=>{const d=new Date(Number(s.time)*1000);return `${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;})();
    rateReadout.textContent=`${prefixLabel} · ↓ 下载 ${fmtRate(s.download)} · ↑ 上传 ${fmtRate(s.upload)}`+(isHourly&&rateData.canPin?' · 点击可联动应用用量':'');
    const px=xOf(s.time);
    cross.setAttribute('x1',px.toFixed(1));cross.setAttribute('x2',px.toFixed(1));
    dotDl.setAttribute('cx',px.toFixed(1));dotDl.setAttribute('cy',yOf(s.download).toFixed(1));
    dotUl.setAttribute('cx',px.toFixed(1));dotUl.setAttribute('cy',yOf(s.upload).toFixed(1));
    const vis=showCross&&s.available!==false?'visible':'hidden';
    cross.setAttribute('visibility',vis);dotDl.setAttribute('visibility',vis);dotUl.setAttribute('visibility',vis);
   };
   const nearestAt=ev=>{const box=svgEl.getBoundingClientRect(),px=(ev.clientX-box.left)*W/Math.max(1,box.width);if(px<padL||px>W-padR)return null;const t=t0+((px-padL)/Math.max(1,iw))*span;return samples.reduce((best,s)=>Math.abs(Number(s.time)-t)<Math.abs(Number(best.time)-t)?s:best,samples[0]);};
   const inspect=ev=>{const nearest=nearestAt(ev);if(!nearest)return;showSample(nearest,true);if(isHourly)timeline.highlightHour(nearest.hourIdx);else if(tlState&&!tlState.isMultiDay&&tlState.rows?.length===24){const hIdx=Math.floor((Number(nearest.time)-tlState.rows[0].time)/3600);timeline.highlightHour(hIdx>=0&&hIdx<24?hIdx:null);}};
   for(const evt of ['pointermove','pointerdown'])hit.addEventListener(evt,inspect);
   hit.addEventListener('click',ev=>{const nearest=nearestAt(ev);if(!nearest)return;if(isHourly&&rateData.canPin)timeline.pinHour(nearest.hourIdx);else showSample(nearest,true);});
   hit.addEventListener('pointerleave',()=>{showSample(defaultSample,false);timeline.highlightHour(null);});
   rateHoverSync=hourIdx=>{
    if(hourIdx==null){hoverBand.setAttribute('visibility','hidden');showSample(defaultSample,false);return;}
    if(isHourly&&samples[hourIdx]){hoverBand.setAttribute('visibility','hidden');showSample(samples[hourIdx],true);return;}
    if(!isHourly&&tlState?.rows?.[hourIdx]){
     const hStart=tlState.rows[hourIdx].time,hEnd=hStart+3600;
     if(hEnd>=t0&&hStart<=t1){const x1=Math.max(padL,xOf(hStart)),x2=Math.min(W-padR,xOf(hEnd));hoverBand.setAttribute('x',x1.toFixed(1));hoverBand.setAttribute('width',Math.max(4,x2-x1).toFixed(1));hoverBand.setAttribute('visibility','visible');}
    }
   };
   showSample(defaultSample,false);rateChartWrap.append(svgEl);
  }
  async function syncRateHistory(){
   const req=++rateReq;syncRateButtons();
   const activeDevice=deviceOptions.find(d=>d.key===selected);
   if(ratePreset==='sync'&&tlState&&tlState.rows?.length&&activeDevice&&rateSource==='device'){
    rateData=buildHourlyRateData(tlState,activeDevice,'');renderRateCard();return;
   }
   rateReadout.textContent='正在加载速率历史…';
   try{
    const st=await callStatus().catch(()=>status);if(req!==rateReq)return;
    const nowSec=Math.floor(Number(st?.now||st?.since)||Date.now()/1000),cutoff=nowSec-7*86400;
    let qStart,qEnd,subLabel;
    if(ratePreset!=='sync'){qEnd=nowSec;qStart=Math.max(cutoff,nowSec-Number(ratePreset));subLabel='WAN 5 秒实时速率 · 保留最近 7 天';}
    else if(tlState&&tlState.rows?.length){
     const pinnedRow=!tlState.isMultiDay?tlState.pinned?.row:null;
     const winStart=pinnedRow?pinnedRow.time:localDayStart(tlState.startStr),winEnd=pinnedRow?pinnedRow.time+3600:localDayStart(tlState.endStr)+86400;
     qEnd=Math.min(winEnd,nowSec);qStart=Math.max(winStart,cutoff);
     if(qEnd<=cutoff||qEnd-qStart<60){rateData=buildHourlyRateData(tlState,activeDevice||null,'超出 7 天 5 秒保留期，已展示分时均速');renderRateCard();return;}
     const labelPart=pinnedRow?(tlState.startStr.slice(5)+' '+pinnedRow.label):(tlState.isMultiDay?(tlState.startStr.slice(5)+' 至 '+tlState.endStr.slice(5)):tlState.startStr);
     subLabel='联动 '+labelPart+' · WAN 5 秒速率'+(winStart<cutoff?'（近 7 天）':'');
    }else{qEnd=nowSec;qStart=Math.max(cutoff,nowSec-86400);subLabel='WAN 5 秒实时速率 · 保留最近 7 天';}
    let res=await callRateHistory(rateIface,qStart,qEnd,240);if(req!==rateReq)return;
    if(!rateIface&&res?.interface==='lo'){const preferred=(res.interfaces||[]).find(n=>n!=='lo');if(preferred){rateIface=preferred;res=await callRateHistory(preferred,qStart,qEnd,240);}}
    if(req!==rateReq)return;
    const ifaceName=res?.interface||rateIface;
    if(ratePreset==='sync'&&tlState&&tlState.rows?.length&&(!res?.samples||!res.samples.length)){rateData=buildHourlyRateData(tlState,activeDevice||null,'该时段暂无 5 秒采样，已展示分时均速');renderRateCard();return;}
    rateData=Object.assign({kind:'wan',samples:[],interfaces:[],step:5},res,{kind:'wan',subtitle:(ifaceName?ifaceName+' · ':'')+subLabel});
    renderRateCard();
   }catch(_e){
    if(req!==rateReq)return;
    if(ratePreset==='sync'&&tlState&&tlState.rows?.length){rateData=buildHourlyRateData(tlState,activeDevice||null,'已切换为分时均速');renderRateCard();}
    else{rateChartWrap.replaceChildren(E('p','za-meta','暂未获取到历史速率数据。'));rateReadout.textContent='无法读取速率历史';}
   }
  }
  timeline.onDataReady=state=>{tlState=state;lastHourlyW=timeline.body.clientWidth||lastHourlyW;if(ratePreset!=='sync')ratePreset='sync';syncRateHistory();};
  timeline.onPinChange=pinned=>{if(tlState)tlState.pinned=pinned;ratePreset='sync';syncRateHistory();};
  timeline.onHoverHour=idx=>rateHoverSync?.(idx);

  root.append(usage);selectUI.enhance(sort);selectUI.enhance(deviceSelect);
  switchTab(activeTab);
  syncRateButtons();refresh(true);
  if(!status?.device_timeline)syncRateHistory();

  let lastWidth=usage.clientWidth;
  new ResizeObserver(entries=>{
   const width=entries[0].contentRect.width;
   if(root.isConnected&&width>0&&width!==lastWidth){
    lastWidth=width;
    if(activeTab==='overview')syncTrendVisibility();
    else if(activeTab==='rates')renderRateCard();
   }
  }).observe(usage);
  return root;
}});
