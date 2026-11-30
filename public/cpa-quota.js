const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const percent=v=>typeof v==='number'?`${(v*100).toFixed(2)}%`:'未知';
const date=t=>t?new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'未返回';
export function quotaSummary(quota){
  if(!quota?.configured)return 'CPA 剩余额度未配置';
  if(!quota.accounts?.length)return quota.error?'CPA 额度读取失败':'CPA 额度读取中…';
  return quota.accounts.map(a=>{
    const windows=['5h','weekly'].map(w=>`${w==='5h'?'5 小时':'周'} ${percent(a.windows.find(b=>b.window===w)?.remaining)}`).join(' · ');
    return `${quota.accounts.length>1?a.label+'：':''}${windows}${a.stale?'（旧读数）':''}`;
  }).join('；');
}
export function quotaPanel(quota,loading=false){
  const accounts=quota?.accounts||[];
  return `<div class="cpa-quota"><div class="row space-between"><strong>CPA Claude · 剩余额度</strong><button type="button" class="small subtle" data-action="refresh-cpa-quota" ${loading||!quota?.configured?'disabled':''}>${loading?'读取中…':'↻ 刷新额度'}</button></div>
    ${!quota?.configured?'<p class="small-text muted">尚未配置 CPA 额度读取</p>':!accounts.length?`<p class="small-text muted">${esc(quota.error||'正在读取额度…')}</p>`:accounts.map(a=>`<div class="quota-account">${accounts.length>1?`<div class="small-text">${esc(a.label)}</div>`:''}${['5h','weekly'].map(window=>{
      const bucket=a.windows.find(w=>w.window===window),remaining=bucket?.remaining;
      return `<div class="quota-window"><div class="row space-between"><span>${window==='5h'?'5 小时限额':'周限额'}</span><strong>${remaining==null?'未返回余额':'剩余 '+percent(remaining)}</strong></div>${remaining==null?'':`<progress max="100" value="${remaining*100}" aria-label="${window==='5h'?'5 小时':'周'}剩余额度">${percent(remaining)}</progress>`}<div class="quota-reset">${bucket?.resetAt?date(bucket.resetAt)+' 重置':'重置时间未返回'}</div></div>`;
    }).join('')}<div class="quota-updated">${a.checkedAt?'更新于 '+date(a.checkedAt):''}${a.stale?' · 旧读数':''}</div>${a.error?`<p class="quota-error">${esc(a.error)}</p>`:''}</div>`).join('')}
    ${quota?.error&&accounts.length?`<p class="quota-error">${esc(quota.error)}</p>`:''}</div>`;
}
