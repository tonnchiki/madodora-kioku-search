(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const {kinds,normalize,prepare,nameMatches,effectMatches,findTeams,matchingMp,mpTotal,comparisonMaxMp,conditionText} = KiokuEngine;
  const units = prepare(KIOKU_DATA.units);
  const unitById = new Map(units.map(u => [u.id,u]));
  const attributes = [['火','fire'],['水','water'],['木','wood'],['光','light'],['闇','dark'],['無','neutral']];
  const attributesByName = new Map(attributes);
  const scopeFilters = ['', '味方全体', '味方単体', '味方複数', '味方', '自身', '敵全体', '敵単体', '敵単体＋隣接', '敵隣接', '敵複数', '攻撃対象', '敵', '付与対象', 'パーティ', '発動者'];
  const scopeLabel = scope => ({'':'指定なし','味方':'味方（範囲問わず）','敵':'敵（範囲問わず）'}[scope] || scope);
  const shortcuts = ['MP回復','SP回復','スピードアップ','行動順アップ'];
  const pendingCategory = '保留（未分類）';
  const categoryOrder = ['バフ','デバフ','状態異常','ブレイク','ヒール','ディフェンス','アタック','固有効果','戦闘・リソース',pendingCategory];
  const healEffects = new Set(['HP回復','継続回復','HP回復量アップ','状態異常解除','デバフ解除','復活']);
  const attackEffects = new Set(['属性ダメージ','追加ダメージ','追撃','反撃']);
  const defenseEffects = new Set(['最大HPアップ','防御力アップ']);
  const gaugeEffects = new Set(['ブレイクゲージ削減量アップ','被ブレイクゲージ削減量アップ']);
  const uniqueFirst = ['カットアウト','チェイン','アクアチェイン','フレイムチェイン','ライトチェイン','ドライブ','属性フィールド'];
  const effectLabel = label => ({'スピードアップ':'スピードアップ（速度）','チェイン':'チェイン（すべて）'}[label] || label);

  function categoryFor({group,label}) {
    if (group === pendingCategory) return group;
    if (healEffects.has(label)) return 'ヒール';
    if (group === '固有効果' || group === '状態異常') return group;
    if (label.includes('ブレイク')) return 'ブレイク';
    if (defenseEffects.has(label) || group === '防御・回復') return 'ディフェンス';
    if (attackEffects.has(label) || group === '攻撃') return 'アタック';
    if (label.startsWith('デバフ') || label === 'バフ解除') return 'デバフ';
    return group;
  }

  const effectByName = new Map();
  for (const unit of units) {
    for (const record of unit.records) {
      if (record.kind === 'support') continue;
      if (!effectByName.has(record.label)) effectByName.set(record.label, {label:record.label, category:categoryFor(record), targets:new Set()});
      const {targets} = effectByName.get(record.label);
      targets.add(record.scope);
      if (record.scope.startsWith('味方')) targets.add('味方');
      if (record.scope.startsWith('敵') || record.scope === '攻撃対象') targets.add('敵');
    }
  }
  const effects = [...effectByName.values()].sort((a,b) => a.label.localeCompare(b.label,'ja'));
  const esc = (value) => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const digits = (value) => Number(value).toLocaleString('ja-JP');
  const badge = (element) => `<span class="element-token ${attributesByName.get(element)}" title="${element}属性">${element}</span>`;
  const isUpcoming = unit => unit.announcement && Date.parse(unit.announcement.availableAt) > Date.now();
  const upcomingBadge = unit => isUpcoming(unit) ? '<span class="upcoming-tag">登場予定</span>' : '';
  const pendingBadge = group => group === pendingCategory ? '<span class="pending-tag">保留</span>' : '';
  const state = {mode:'team',requests:[],elements:new Set(),catalogLimit:20};
  const categoryInput = $('effect-category');
  let worker;
  let timer;
  let requestNumber = 0;
  let lastDetailTrigger;

  $('unit-count').textContent = `★5 ${digits(units.length)}キオク`;
  const upcomingCount = units.filter(isUpcoming).length;
  $('snapshot').textContent = `データ更新 ${KIOKU_DATA.snapshot.replaceAll('-','/')}${upcomingCount ? ` · 登場予定${upcomingCount}種を含む` : ''}`;
  $('elements').innerHTML = attributes.map(([name, color]) => `<button type="button" class="element-button ${color}" aria-label="${name}属性" aria-pressed="false" data-element="${name}">${name}</button>`).join('');
  categoryInput.innerHTML = '<option value="">種類を選ぶ</option>' + categoryOrder.map(category => `<option>${category}</option>`).join('');
  $('effect-shortcuts').innerHTML = shortcuts.map(label => `<button type="button" data-effect="${esc(label)}" class="suggestion-chip" aria-pressed="false">${esc(label)}</button>`).join('');

  function renderEffectOptions() {
    const category = categoryInput.value;
    const available = effects.filter(e => e.category === category || category === 'ヒール' && e.label === 'MP回復').map(e => e.label);
    const first = category === '固有効果' ? uniqueFirst : shortcuts;
    const labels = [...first.filter(label => available.includes(label)), ...available.filter(label => !first.includes(label))];
    $('effect-options').hidden = !category || (category === pendingCategory && !labels.length);
    const pendingHelp = $('pending-help');
    if (pendingHelp) {
      pendingHelp.hidden = category !== pendingCategory;
      pendingHelp.textContent = labels.length ? '※詳しい方、教えてください。' : '現在、保留中の効果はありません。';
    }
    $('effect-list').innerHTML = labels.map(label => `<label><input type="checkbox" value="${esc(label)}" ${state.requests.some(r=>r.label===label)?'checked':''}><span>${esc(effectLabel(label))}</span></label>`).join('');
  }

  function toggleEffect(label, checked) {
    if (checked && !state.requests.some(r=>r.label===label)) state.requests.push({label,scope:''});
    if (!checked) state.requests = state.requests.filter(r=>r.label!==label);
    update();
  }

  function scopeOptions(label, selected, index) {
    const available = scopeFilters.filter(scope => !scope || effectByName.get(label)?.targets.has(scope));
    const alreadyChosen = scope => state.requests.some((r,i) => i !== index && r.label === label && r.scope === scope);
    const options = available.map(scope => `<option value="${scope}" ${scope===selected?'selected':''} ${alreadyChosen(scope)?'disabled':''}>${esc(scopeLabel(scope))}</option>`);
    if (index === state.requests.findIndex(r=>r.label===label) && available.some(scope=>scope && scope!==selected && !alreadyChosen(scope))) {
      options.push('<option value="add-scope">別の対象も追加…</option>');
    }
    return options.join('');
  }

  function renderSelections() {
    const chosen = new Set(state.requests.map(r=>r.label));
    $('selected-section').hidden = !chosen.size;
    for (const btn of $('effect-shortcuts').children) btn.setAttribute('aria-pressed',chosen.has(btn.dataset.effect));
    for (const checkbox of $('effect-list').querySelectorAll('input')) checkbox.checked = chosen.has(checkbox.value);
    $('scope-help').hidden = !state.requests.some(r=>effectByName.get(r.label).targets.has('味方'));
    $('selected-effects').innerHTML = state.requests.map((r,i) => `<div class="selected-effect"><span>${esc(r.label)}</span><select aria-label="${esc(r.label)}の対象・範囲" aria-describedby="scope-help" data-scope="${i}">${scopeOptions(r.label,r.scope,i)}</select><button class="icon-button" type="button" data-remove="${i}" aria-label="${esc(r.label)}を外す">×</button></div>`).join('');
    for (const btn of $('elements').children) btn.setAttribute('aria-pressed', state.elements.has(btn.dataset.element));
    $('prefer-row').hidden = state.mode !== 'team' || !state.elements.size;
  }

  function showExtraScope(index, select) {
    const {label,scope} = state.requests[index];
    select.value = scope;
    $('extra-scope-row')?.remove();
    const possible = scopeFilters.filter(value => value && effectByName.get(label).targets.has(value) && !state.requests.some(r=>r.label===label && r.scope===value));
    select.closest('.selected-effect').insertAdjacentHTML('afterend',`<div id="extra-scope-row" class="selected-effect"><span>${esc(label)}</span><select id="extra-scope" aria-label="${esc(label)}に追加する対象"><option value="">対象を選ぶ</option>${possible.map(value=>`<option value="${value}">${esc(scopeLabel(value))}</option>`).join('')}</select><button class="icon-button" id="cancel-extra-scope" type="button" aria-label="追加を取り消す">×</button></div>`);
    const extra = $('extra-scope');
    extra.addEventListener('change',()=>{
      if (!extra.value) return;
      const row = state.requests.length;
      state.requests.push({label,scope:extra.value});
      update();
      document.querySelector(`[data-scope="${row}"]`)?.focus();
    });
    $('cancel-extra-scope').addEventListener('click',()=>{ $('extra-scope-row').remove(); select.focus(); });
    extra.focus();
  }

  const options = () => ({kind:$('kind').value,maxLevel:Number($('max-level').value),elements:[...state.elements],prefer:state.mode==='team' && $('prefer').checked});
  function update() {
    renderSelections();
    const mpActive = state.requests.some(req=>req.label==='MP回復');
    $('mp-hint').hidden = !mpActive;
    $('mp-hint').textContent = mpActive ? `MP回復は${state.mode==='team'?'同じ編成人数なら':''}合計が多い順。5人編成で発動条件を満たし、各キオクの最大の回復効果を1回ずつ使う想定です。割合回復は対象の最大MPを${comparisonMaxMp}として換算します。` : '';
    $('filtered-name-hint').hidden = true;
    state.catalogLimit = 20;
    requestNumber++;
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    $('results').setAttribute('aria-busy','false');
    if (state.mode === 'catalog') return renderCatalog();
    if (!state.requests.length) return renderEmpty();
    $('summary').textContent = '検索中…';
    $('results').setAttribute('aria-busy','true');
    const token = requestNumber;
    const payload = {requests:state.requests.map(r=>({...r})),options:options()};
    const finish = (result) => {
      if (token !== requestNumber) return;
      worker?.terminate();
      worker = undefined;
      $('results').setAttribute('aria-busy','false');
      renderTeams(result);
    };
    const fallback = () => finish(findTeams(units,payload.requests,payload.options));
    timer = setTimeout(() => {
      if (location.protocol === 'file:' || typeof Worker !== 'function') return fallback();
      try {
        worker = new Worker('worker.js');
        worker.onmessage = ({data}) => data.error ? fallback() : finish(data.result);
        worker.onerror = fallback;
        worker.postMessage(payload);
      } catch { fallback(); }
    }, 30);
  }

  function renderEmpty() {
    $('summary').textContent = '';
    $('results').innerHTML = `<div class="empty-state"><span class="empty-emblem" aria-hidden="true">✦</span><h3>まずは効果を1つ選ぶ</h3><p>効果ごとに「味方全体」や「敵単体」などの対象を指定できます。</p><button type="button" class="button-secondary" id="sample">まばゆの例で試す</button></div>`;
  }

  function mpReadout(record) {
    const mp = record?.mp;
    if (!mp) return '';
    const amount = `1人あたり +${digits(mp.amount)}${mp.percent?'%':' MP'}`;
    if (!mp.recipients) return `<span class="mp-metric">${amount} · 対象人数で変動</span>`;
    const recipients = `${mp.upperBound?'最大':''}${mp.recipients}人`;
    const total = `${mp.percent || mp.upperBound ? '合計目安' : '合計'} +${digits(mpTotal(record))} MP`;
    return `<span class="mp-metric">${amount} × ${recipients} <strong>${total}</strong></span>`;
  }

  const parameterValue = ([,amount,unit,operator]) => `${operator}${digits(amount)}${unit}`;

  function gaugeSummary(effect) {
    if (!gaugeEffects.has(effect.item)) return '';
    const increases = new Map(effect.params.map(param => [param[0],param]));
    const fixed = increases.get('増加量');
    if (fixed) return parameterValue(fixed) + (fixed[2] === '%' ? '' : '（固定値）');
    const perMagic = increases.get('魔力1あたり');
    const cap = increases.get('増加量の上限');
    if (perMagic && cap) return `魔力1につき ${parameterValue(perMagic)}（最大 ${parameterValue(cap)}）`;
    if (cap) return `最大 ${parameterValue(cap)}（段階ごとの値は未確認）`;
    const levelValues = effect.params.filter(([key]) => key.startsWith('Lv.'));
    if (levelValues.length) return levelValues.map(param => `${param[0]} ${parameterValue(param)}`).join(' / ');
    const hpValues = effect.params.filter(([key]) => key.startsWith('HP'));
    if (hpValues.length) return `${parameterValue(hpValues[0])}～${parameterValue(hpValues.at(-1))}（残りHPに応じて増加）`;
    return '増加量未確認';
  }

  function renderTeams({teams,missing}) {
    $('summary').textContent = `${digits(teams.length)}件${teams.length===16?'を表示':''}`;
    if (!teams.length) {
      const absent = missing.map(i=>state.requests[i]).map(r=>`${esc(r.label)}${r.scope?`（${esc(scopeLabel(r.scope))}）`:''}`);
      $('results').innerHTML = `<div class="empty-state"><h3>条件を満たす編成がありません</h3><p>${absent.length ? `候補が見つからなかった効果は ${absent.join('、')} です。` : '5人以内で選択した効果のすべてを満たす組み合わせは見つかりませんでした。'}</p></div>`;
      return;
    }
    $('results').innerHTML = teams.map((team,i) => `<article class="team-card"><header><h3>${team.members.length}人編成</h3>${i===0?'<span class="best-chip">最少人数</span>':''}${team.mp && team.members.length>1?`<span class="team-mp">回復合計の目安 +${digits(team.mp)} MP</span>`:''}${$('prefer').checked && state.elements.size ? `<span class="team-note">推奨属性 ${team.preferred}人</span>` : ''}</header>
      ${team.members.map(member => {
        const unit = unitById.get(member.id);
        return `<div class="team-member"><button type="button" class="unit-button" data-unit="${unit.id}">${badge(unit.element)}<span><strong>${esc(unit.girl)}</strong> ${upcomingBadge(unit)}<small>${esc(unit.name)}</small></span><span class="member-action">詳細</span></button>
        <div class="member-effects">${member.effects.map(j => {
          const r = state.requests[j];
          const opts = {...options(),maxLevel:member.level};
          const hit = r.label==='MP回復' ? matchingMp(unit,[r],opts)[0] : unit.records.filter(e=>effectMatches(e,r,opts)).sort((a,b)=>a.level-b.level || Boolean(a.condition)-Boolean(b.condition))[0];
          const gauge = hit && gaugeSummary(hit);
          return hit ? `<div class="member-effect"><span>${esc(r.label)}</span>${pendingBadge(hit.group)}<span class="result-scope">${esc(hit.scope)}</span>${hit.level ? `<span class="unlock">${hit.level}凸以上</span>` : ''}<span class="result-source">${kinds[hit.kind]}</span>${hit.condition ? `<small class="result-condition">${esc(hit.condition)}</small>` : ''}${r.label==='MP回復'?mpReadout(hit):''}${gauge?`<small class="gauge-summary">${esc(gauge)}</small>`:''}</div>` : '';
        }).join('')}</div></div>`;
      }).join('')}</article>`).join('');
  }

  function renderCatalog() {
    const opts=options();
    const nameQuery=$('query').value;
    const query=normalize(nameQuery);
    const mpRequests=state.requests.filter(req=>req.label==='MP回復');
    const nameHits = new Set(query ? units.filter(u=>nameMatches(u,nameQuery)).map(u=>u.id) : []);
    const matching=units.filter(u => {
      if (opts.elements.length && !opts.elements.includes(u.element)) return false;
      if (query && !nameHits.has(u.id) && !u.records.some(r => normalize([r.label,r.target,r.condition].join(' ')).includes(query) && effectMatches(r,{},opts))) return false;
      if (!state.requests.length && opts.kind && !u.records.some(r=>effectMatches(r,{},opts))) return false;
      return state.requests.every(req=>u.records.some(r=>effectMatches(r,req,opts)));
    });
    const hidden = nameHits.size - matching.filter(u=>nameHits.has(u.id)).length;
    $('filtered-name-hint').hidden = !hidden;
    $('filtered-name-message').textContent = hidden ? `名前が一致したキオクのうち${digits(hidden)}件は、効果や属性などの条件で非表示です。` : '';
    const recoveries = new Map();
    if (mpRequests.length) {
      for (const u of matching) recoveries.set(u.id,matchingMp(u,mpRequests,opts)[0]);
      matching.sort((a,b)=>mpTotal(recoveries.get(b.id))-mpTotal(recoveries.get(a.id)) || Number(Boolean(recoveries.get(a.id)?.mp?.percent))-Number(Boolean(recoveries.get(b.id)?.mp?.percent)));
    }
    $('summary').textContent = `${digits(matching.length)}件`;
    $('results').innerHTML = matching.length ? matching.slice(0,state.catalogLimit).map(u => {
      const ordered = {special:0,skill:1,ability:2,asc:3,normal:4,support:5};
      const prominence = record => record.group === '固有効果' ? Number(['チェイン','ドライブ','属性フィールド'].includes(record.label)) : 2;
      const matches = u.records.filter(r=>effectMatches(r,{},opts) && (state.requests.length?state.requests.some(req=>effectMatches(r,req,opts)):(opts.kind || r.kind!=='normal' && r.kind!=='asc'))).sort((a,b)=>a.level-b.level || prominence(a)-prominence(b) || ordered[a.kind]-ordered[b.kind]);
      const labels = new Map();
      for (const m of matches) {
        const key = `${m.label}|${m.scope}|${m.level}`;
        if (!labels.has(key)) labels.set(key,m);
      }
      const displayed=[...labels.values()].slice(0, state.requests.length ? 12 : 5);
      const recovery=recoveries.get(u.id);
      const mpLine=recovery?`<div class="catalog-mp">${mpReadout(recovery)}<span class="result-source">${kinds[recovery.kind]} · ${esc(recovery.scope)}</span>${recovery.level?`<span class="unlock">${recovery.level}凸以上</span>`:''}${recovery.condition?`<small class="result-condition">${esc(recovery.condition)}</small>`:''}</div>`:'';
      const tags = displayed.map(m => {
        const gauge = state.requests.some(req => req.label === m.label) && gaugeSummary(m);
        return `<span class="tag${m.group==='固有効果'?' tag-special':''}" ${m.condition?`title="${esc(m.condition)}"`:''}>${esc(m.label)} ${pendingBadge(m.group)}<small>${esc(m.scope)}</small>${m.level?` <b>${m.level}凸以上</b>`:''}${gauge?` <small>${esc(gauge)}</small>`:''}</span>`;
      }).join('');
      return `<article class="catalog-card"><button type="button" class="unit-button" data-unit="${u.id}">${badge(u.element)}<span><strong>${esc(u.girl)}</strong> ${upcomingBadge(u)}<small>${esc(u.name)} <span class="dot-text">·</span> ${esc(u.role)}</small></span><span class="member-action">詳細</span></button>${mpLine}<div class="catalog-matches">${tags}</div></article>`;
    }).join('') + (matching.length>state.catalogLimit ? `<button type="button" class="button-secondary more" id="more">さらに表示（残り${matching.length-state.catalogLimit}件）</button>` : '') : '<div class="empty-state"><h3>一致するキオクがありません</h3><p>属性や効果の対象、凸数の条件を調整してください。</p></div>';
  }

  function detailFacts(facts, review = 0) {
    const reviewNote = review ? `<p class="review-note">要確認 ${digits(review)}項目 · 複合条件や固有効果の続きは参照元を確認</p>` : '';
    if (!facts.length) return reviewNote || '<p class="no-facts">登録済みの効果なし</p>';
    return `<ul class="facts">${facts.map(f => {
      const condition = conditionText(f);
      const labels = [...new Set([f.item,...f.tags.map(([,label])=>label)])];
      const values = f.params.map(param => {
        const key = gaugeEffects.has(f.item) && param[0] === '増加量' && !param[2] ? '増加量（固定値）' : param[0];
        return `<div><dt>${esc(key)}</dt><dd>${esc(parameterValue(param))}</dd></div>`;
      }).join('');
      const gauge = gaugeSummary(f);
      const uncertainty = gauge.includes('未確認') ? `<small class="condition">${gauge === '増加量未確認' ? gauge : '段階ごとの値は未確認'}</small>` : '';
      const reference = f.reference ? `<a class="fact-reference" href="${esc(f.reference)}" target="_blank" rel="noopener noreferrer">数値の参照元（Puella Magi Wiki）</a>` : '';
      const legacy = f.wiki || f.reference || f.official ? '' : '<small class="legacy-label">補足資料</small>';
      const pending = f.tags.some(([group]) => group === pendingCategory);
      return `<li><div class="fact-heading"><strong>${esc(labels.join('・'))}</strong>${f.target?`<span class="tag">${esc(f.target)}</span>`:''}${pending?pendingBadge(pendingCategory):''}${legacy}</div>${values?`<dl class="fact-values">${values}</dl>`:''}${uncertainty}${condition?`<small class="condition">${esc(condition)}</small>`:''}${reference}</li>`;
    }).join('')}</ul>${reviewNote}`;
  }

  function detailStats(stats, announcement) {
    if (announcement) {
      const {hp,atk,defense,spd} = announcement.stats;
      return `<section class="detail-section"><h3>ステータス（公式紹介値）</h3>
        <table class="detail-stats"><thead><tr><th scope="col">項目</th><th scope="col">紹介時の値</th></tr></thead><tbody>
        ${[['HP',hp],['攻撃力',atk],['防御力',defense],['スピード',spd]].map(([label,amount]) => `<tr><th scope="row">${label}</th><td>${digits(amount)}</td></tr>`).join('')}
        </tbody></table><p class="skill-name">初期値は資料に未掲載。</p></section>`;
    }
    if (!stats || !Object.keys(stats).length) return '';
    const value = key => stats[key] == null ? '未掲載' : digits(stats[key]);
    return `<section class="detail-section"><h3>ステータス</h3>
      <table class="detail-stats"><thead><tr><th scope="col">項目</th><th scope="col">初期値</th><th scope="col">最大値</th></tr></thead><tbody>
      ${[['HP','hp'],['攻撃力','atk'],['防御力','def']].map(([label,key]) => `<tr><th scope="row">${label}</th><td>${value(key+'1')}</td><td>${value(key+'_max')}</td></tr>`).join('')}
      </tbody></table><dl class="fact-values"><div><dt>スピード</dt><dd>${value('spd')}</dd></div></dl></section>`;
  }

  function showDetail(id, trigger) {
    const u=unitById.get(id);
    if (!u) return;
    lastDetailTrigger=trigger;
    const section=(key,skill)=>`<section class="detail-section" id="view-${key}"><h3>${kinds[key] || '専用EX晶花アビリティ'}</h3>${skill.name && skill.name!==u.name && skill.name!==kinds[key]?`<p class="skill-name">${esc(skill.name)}</p>`:''}${detailFacts(skill.effects,skill.review)}</section>`;
    const sources = u.announcement
      ? `<a class="detail-source" href="${esc(u.source)}" target="_blank" rel="noopener noreferrer">参照元（11/27 公式放送）</a>`
      : u.wiki
      ? `<a class="detail-source" href="${esc(u.source)}" target="_blank" rel="noopener noreferrer">主な参照元（Puella Magi Wiki）</a>`
      : '<p class="skill-name">Puella Magi Wikiの個別ページは未確認。</p>';
    const facts = [...Object.values(u.skills).flatMap(skill => skill.effects), ...Object.values(u.ascensions).flat()];
    const hasLegacy = u.legacySource && facts.some(f => !f.wiki && !f.reference && !f.official);
    const timing = u.announcement ? u.announcement.earlyExchange
      ? '11/30 12:00からかえで・レナのうち1種を先行交換可。12/9 12:00からピックアップ。'
      : '11/30 12:00から登場。' : '';
    $('detail-content').innerHTML = `<header class="detail-heading">${badge(u.element)}<div><p>★${u.rarity} <span class="dot-text">·</span> ${esc(u.role)} ${upcomingBadge(u)}</p><h2 id="detail-title">${esc(u.girl)}</h2><p class="detail-kioku">${esc(u.name)}</p></div><button class="icon-button close" type="button" id="close-detail" aria-label="詳細を閉じる" autofocus>×</button></header>
      <div class="detail-body">${timing?`<p class="skill-name">${esc(timing)}</p>`:''}${detailStats(u.wiki?.stats,u.announcement)}${['special','skill','ability'].filter(key=>u.skills[key]).map(key=>section(key,u.skills[key])).join('')}
        <section class="detail-section"><h3>限界突破</h3><p class="skill-name">各段階でHP・攻撃力・防御力 +2%。追加効果は以下のとおり。</p>
        ${Object.entries(u.ascensions).map(([level,facts])=>`<div class="ascension"><h4><span class="unlock">${level}凸以上</span></h4>${detailFacts(facts,u.ascensionReview[level])}</div>`).join('')}</section>
        <details class="extra-details"><summary>通常攻撃・サポートアビリティ</summary>${['normal','support'].filter(key=>u.skills[key]).map(key=>section(key,u.skills[key])).join('')}</details>
        ${u.skills.ex?`<details class="extra-details"><summary>専用EX晶花アビリティ</summary>${section('ex',u.skills.ex)}</details>`:''}
        <p class="skill-name">${u.announcement?'公式紹介時の最大強化時の効果。':'公開資料から構造化。'}実機未照合。</p>
        <div class="detail-sources">${sources}${hasLegacy ? `<a class="detail-source" href="${esc(u.legacySource)}" target="_blank" rel="noopener noreferrer">補足資料（Game8）</a>` : ''}</div>
      </div>`;
    $('detail').showModal();
    $('detail').scrollTop=0;
  }

  function setMode(mode) {
    state.mode=mode;
    $('team-tab').setAttribute('aria-pressed',mode==='team');
    $('catalog-tab').setAttribute('aria-pressed',mode==='catalog');
    $('catalog-query').hidden=mode==='team';
    $('attr-heading').textContent=mode==='team'?'推奨属性':'属性';
    $('results-title').textContent=mode==='team'?'編成候補':'キオク一覧';
    $('result-hint').textContent=mode==='team'?'必要な効果がすべてそろう候補を、少ない人数から表示します。発動条件は各キオクの詳細で確認できます。':'効果・対象・属性で絞り込めます。キオクを開くと効果の数値や発動条件を確認できます。';
    update();
  }

  function clearFilters() {
    state.requests=[];
    state.elements.clear();
    categoryInput.value='';
    renderEffectOptions();
    $('kind').value='';
    $('max-level').value='5';
    $('prefer').checked=false;
  }

  document.addEventListener('click', (event) => {
    const el=event.target.closest('button');
    if (!el) {
      if (event.target===$('detail')) $('detail').close();
      return;
    }
    if (el.dataset.effect) {
      toggleEffect(el.dataset.effect,el.getAttribute('aria-pressed')!=='true');
    }
    if (el.dataset.unit) showDetail(el.dataset.unit,el);
    if (el.dataset.mode) setMode(el.dataset.mode);
    if (el.dataset.remove!==undefined) {
      state.requests.splice(Number(el.dataset.remove),1);
      update();
      const neighbor = $('selected-effects').querySelector('[data-remove]');
      (neighbor || categoryInput).focus();
    }
    if (el.dataset.element) {
      const element=el.dataset.element;
      if (state.elements.has(element)) state.elements.delete(element); else state.elements.add(element);
      update();
    }
    if (el.id==='sample') {
      state.elements.clear();
      $('kind').value='';
      $('max-level').value='5';
      $('prefer').checked=false;
      state.requests=[{label:'カットアウト',scope:'味方単体'},{label:'行動順アップ',scope:'味方全体'},{label:'SP回復',scope:'パーティ'}];
      state.elements.add('光');
      update();
    }
    if (el.id==='reset') {
      clearFilters();
      $('query').value='';
      update();
    }
    if (el.id==='name-only') {
      clearFilters();
      update();
      $('query').focus();
    }
    if (el.id==='more') {
      state.catalogLimit+=20;
      const priorCount=document.querySelectorAll('.catalog-card').length;
      renderCatalog();
      document.querySelectorAll('.catalog-card .unit-button')[priorCount]?.focus();
    }
    if (el.id==='close-detail') $('detail').close();
  });
  document.addEventListener('change',(e)=>{
    if (e.target.dataset.scope!==undefined) {
      const i=Number(e.target.dataset.scope);
      if (e.target.value==='add-scope') return showExtraScope(i,e.target);
      state.requests[i].scope=e.target.value;
      update();
      document.querySelector(`[data-scope="${i}"]`)?.focus();
    } else if (['prefer','kind','max-level'].includes(e.target.id)) update();
  });
  $('detail').addEventListener('close',()=>lastDetailTrigger?.focus());
  $('query').addEventListener('input', update);
  categoryInput.addEventListener('change',()=>renderEffectOptions());
  $('effect-list').addEventListener('change',event=>toggleEffect(event.target.value,event.target.checked));
  renderEffectOptions();
  update();
})();
