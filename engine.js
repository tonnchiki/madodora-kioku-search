(() => {
  'use strict';

  const kinds = {special:'必殺技', skill:'戦闘スキル', ability:'アビリティ', asc:'限界突破', normal:'通常攻撃', support:'サポートアビリティ'};
  const normalize = (value) => value.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0)-96)).replace(/\s+/g, '');
  const comparisonMaxMp = 100;
  const variantNames = ['ハロウィン','クリスマス','水着','晴着','アノマリア','叛逆','廻天','ドッペル','パティシエール'];
  const nameModifiers = variantNames.map(normalize);
  const nameConnector = new RegExp(`(${nameModifiers.join('|')})の`, 'g');
  const nameKey = (value) => normalize(value).replace(/晴れ着/g,'晴着').replace(/[()[\]【】《》「」・☆★!]/g,'').replace(nameConnector,'$1');

  function conditionText(effect) {
    const labels = effect.qualifiers.map(([kind, subject, operator, amount, unit]) => {
      if (kind === '閾値') return `${subject} ${operator === '＝' ? '＝ ' : ''}${amount}${unit}${operator === '＝' ? '' : operator}`;
      if (kind === '条件関係') return '発動条件：いずれか';
      if (kind === '発動') return `${subject}発動`;
      if (kind === '効果中') return `${subject}中`;
      if (!subject) return kind;
      if (kind === '必要量') return `必要${subject} ${amount}${unit}`;
      return `${kind}：${subject}`;
    });
    if (effect.review) labels.push('条件・詳細の一部は要確認');
    return labels.join(' / ');
  }

  function prepare(units) {
    return units.map(unit => {
      const records = [];
      function expand(kind, level, rows) {
        for (const row of rows) {
          const condition = conditionText(row);
          for (const [group, label, scope] of row.tags) records.push({...row, condition, kind, level, group, label, scope});
        }
      }
      for (const [kind, skill] of Object.entries(unit.skills)) expand(kind, 0, skill.effects);
      for (const [level, rows] of Object.entries(unit.ascensions)) expand('asc', Number(level), rows);
      const names = [unit.girl,...(unit.aliases || [])].map(nameKey);
      const character = nameKey(unit.character || unit.girl);
      const kioku = nameKey(unit.name);
      const keywords = new Set([kioku,character,...names, ...Object.values(unit.skills).map(s=>nameKey(s.name))]);
      for (const name of names) {
        keywords.add(name+kioku);
        keywords.add(kioku+name);
        const modifier = nameModifiers.find(prefix=>name.startsWith(prefix));
        if (modifier) {
          keywords.add(modifier+character);
          keywords.add(character+modifier);
        }
      }
      return {...unit, records, keywords:[...keywords].filter(Boolean)};
    });
  }

  function nameMatches(unit, query) {
    const key = nameKey(query);
    return Boolean(key) && unit.keywords.some(name=>name.includes(key));
  }

  function scopeMatches(scope, filter) {
    if (!filter) return true;
    if (filter === '味方') return scope.startsWith('味方');
    if (filter === '敵') return scope.startsWith('敵') || scope === '攻撃対象';
    return scope === filter;
  }

  function effectMatches(record, request, options) {
    if (record.level > options.maxLevel || !scopeMatches(record.scope, request.scope)) return false;
    if (request.label && record.label !== request.label) return false;
    if (options.kind) return record.kind === options.kind || record.kind === 'asc' && Boolean(record.triggers?.includes(options.kind));
    return record.kind !== 'support';
  }

  function mpTotal(record) {
    const mp = record?.mp;
    if (!mp?.recipients) return 0;
    const perRecipient = mp.percent ? mp.amount * comparisonMaxMp / 100 : mp.amount;
    return Math.round(perRecipient * mp.recipients * 100) / 100;
  }

  function matchingMp(unit, requests, options) {
    if (!requests.length) return [];
    return unit.records.filter(record => record.label === 'MP回復' && requests.some(req=>effectMatches(record,req,options)))
      .sort((a,b) => mpTotal(b)-mpTotal(a) || Number(Boolean(a.mp?.percent))-Number(Boolean(b.mp?.percent)) || a.level-b.level || Boolean(a.condition)-Boolean(b.condition));
  }

  function findTeams(units, requests, options, limit = 16) {
    const full = (1n << BigInt(requests.length)) - 1n;
    const bits = requests.map((_, i) => 1n << BigInt(i));
    const wanted = new Set(options.elements);
    const eligible = units.filter(u => !wanted.size || options.prefer || wanted.has(u.element));
    const mpRequests = requests.filter(req=>req.label==='MP回復');
    const candidates = eligible.map(unit => {
      const levels = requests.map(req => {
        let min = Infinity;
        for (const record of unit.records) {
          if (record.level < min && effectMatches(record, req, options)) min = record.level;
        }
        return min;
      });
      const mask = levels.reduce((state, level, i) => Number.isFinite(level) ? state | bits[i] : state, 0n);
      const preference = wanted.size && wanted.has(unit.element) ? 1 : 0;
      const recoveries = matchingMp(unit,mpRequests,options);
      const mpAtLevel = Array.from({length:options.maxLevel+1},(_,level) => mpTotal(recoveries.find(record=>record.level<=level)));
      return {id:unit.id, mask, levels, preference, mpAtLevel};
    }).filter(c => c.mask !== 0n);
    const byBit = bits.map(bit => candidates.filter(c => c.mask & bit));
    const missing = byBit.flatMap((matches, i) => matches.length ? [] : [i]);
    if (missing.length || !requests.length) return {teams:[], missing};

    // Identical coverage, unlock costs, and recovery scores are interchangeable.
    // More than this many representatives cannot enter the first result page.
    const signatures = new Map();
    const representatives = candidates.sort((a,b) => a.id.localeCompare(b.id, 'en')).filter(c => {
      const key = `${c.preference}|${c.levels.join(',')}|${c.mpAtLevel.join(',')}`;
      const count = signatures.get(key) || 0;
      signatures.set(key, count + 1);
      return count < limit;
    });
    const choices = representatives.flatMap(c => {
      const levels = new Set(c.levels.filter(Number.isFinite));
      c.mpAtLevel.forEach((mp,level) => { if (level && mp>c.mpAtLevel[level-1]) levels.add(level); });
      return [...levels].sort((a,b) => a-b).map(level => ({
        id:c.id, level, preference:c.preference, mp:c.mpAtLevel[level],
        mask:c.levels.reduce((mask, needed, i) => needed <= level ? mask | bits[i] : mask, 0n),
        effects:c.levels.flatMap((needed, i) => needed <= level ? [i] : []),
      }));
    });
    const inverted = bits.map(bit => choices.filter(c => c.mask & bit));
    const bitOrder = bits.map((_, i) => i).sort((a,b) => inverted[a].length-inverted[b].length);
    const canPrefer = choices.some(c => c.preference);
    const maximumMp = Math.max(0,...choices.map(c=>c.mp));
    const smallestIds = representatives.slice(0,10).map(c => c.id);
    const teams = [];
    let depth = 0;
    let best = [];
    let seen;

    const compare = (a,b) => b.mp-a.mp || b.preferred-a.preferred || a.cost-b.cost || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    function walk(members, mask, cost, preferred, mp) {
      if (mask === full) {
        if (members.length !== depth) return;
        // Keep only combinations in which removing any member loses an effect.
        if (members.some((_, i) => members.reduce((union,c,j) => i===j ? union : union|c.mask, 0n) === full)) return;
        const ordered = [...members].sort((a,b) => a.id.localeCompare(b.id, 'en'));
        const key = ordered.map(c => c.id).join(',');
        if (seen.has(key) && compare({mp,preferred,cost,key},seen.get(key)) >= 0) return;
        seen.set(key,{mp,preferred,cost,key});
        const team = {members:ordered.map(({id,level,effects}) => ({id,level,effects})), preferred, cost, key, mp};
        if (best.length === limit-teams.length && compare(team,best.at(-1)) >= 0) return;
        best = best.filter(previous => previous.key !== key);
        best.push(team);
        best.sort(compare);
        if (best.length > limit-teams.length) best.pop();
        return;
      }
      if (members.length === depth) return;
      const remaining = depth-members.length;
      const worst = best.length === limit-teams.length && best.at(-1);
      const highestPreference = preferred + (canPrefer ? remaining : 0);
      const highestMp = mp + maximumMp*remaining;
      if (worst && highestMp < worst.mp) return;
      if (worst && highestMp === worst.mp && (highestPreference < worst.preferred || highestPreference === worst.preferred && cost > worst.cost)) return;
      if (worst && highestMp === worst.mp && highestPreference === worst.preferred && cost === worst.cost) {
        const ids = members.map(c=>c.id);
        const optimistic = ids.concat(smallestIds.filter(id=>!ids.includes(id)).slice(0,remaining)).sort((a,b)=>a.localeCompare(b,'en')).join(',');
        if (optimistic >= worst.key) return;
      }
      const needed = full ^ mask;
      const focus = bitOrder.find(i => needed & bits[i]);
      for (const c of inverted[focus]) {
        if (members.some(m => m.id === c.id || !(m.mask & ~c.mask))) continue;
        walk([...members, c], mask | c.mask, cost+c.level, preferred+c.preference, mp+c.mp);
      }
    }

    for (depth = 1; depth <= Math.min(5, requests.length) && teams.length < limit; depth++) {
      seen = new Map();
      best = [];
      walk([], 0n, 0, 0, 0);
      teams.push(...best);
    }
    return {teams, missing};
  }

  globalThis.KiokuEngine = {kinds, normalize, prepare, nameMatches, effectMatches, scopeMatches, findTeams, matchingMp, mpTotal, comparisonMaxMp, conditionText};
})();
