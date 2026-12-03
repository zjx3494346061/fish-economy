window.__ModuleLoader__.load({
  id: 'fish-economy',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    // 所有读写走 DSH 宿主提供的插件 HTTP 桥；不碰包内 config.json（本机是线上软链）。
    const api = async (path, body) => {
      const res = await fetch(`/fish-economy/${path}`, body === undefined
        ? { cache: 'no-store' }
        : {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      let data = null;
      try { data = await res.json(); } catch { throw new Error(`请求 ${path} 失败（${res.status}）`); }
      if (!data || data.ok !== true) throw new Error(data?.error || `请求 ${path} 失败`);
      return data;
    };

    const c = {
      text: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      borderStrong: 'var(--dsw-alias-border-l2)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
    };
    const S = {
      page: { display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 2px 32px', color: c.text, fontSize: 13 },
      hero: { display: 'flex', flexDirection: 'column', gap: 4 },
      title: { margin: 0, fontSize: 18, fontWeight: 600 },
      sub: { margin: 0, color: c.muted, fontSize: 12, lineHeight: 1.5 },
      card: {
        border: `1px solid ${c.border}`, borderRadius: 10, background: c.layer1,
        padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12,
      },
      cardTitle: { fontSize: 12, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: c.muted },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
      rowMain: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 },
      rowName: { fontWeight: 500 },
      hint: { color: c.muted, fontSize: 12, lineHeight: 1.5 },
      input: {
        width: 160, padding: '7px 10px', borderRadius: 7, border: `1px solid ${c.borderStrong}`,
        background: c.layer2, color: c.text, fontSize: 13, outline: 'none', font: 'inherit', flex: 'none',
      },
      num: { width: 88, textAlign: 'center' },
      textarea: {
        width: '100%', minHeight: 64, padding: '7px 10px', borderRadius: 7,
        border: `1px solid ${c.borderStrong}`, background: c.layer2, color: c.text,
        fontSize: 13, outline: 'none', font: 'inherit', lineHeight: 1.6, resize: 'vertical', boxSizing: 'border-box',
      },
      toggle: (on) => ({
        width: 36, height: 20, borderRadius: 10, border: `1px solid ${on ? c.brand : c.borderStrong}`,
        background: on ? c.brand : c.layer2, position: 'relative', cursor: 'pointer', flex: 'none', transition: 'background 120ms ease',
      }),
      knob: (on) => ({
        position: 'absolute', top: 2, left: on ? 18 : 2, width: 14, height: 14,
        borderRadius: 7, background: on ? '#fff' : c.muted, transition: 'left 120ms ease',
      }),
      button: (primary) => ({
        padding: '7px 14px', borderRadius: 7, border: `1px solid ${primary ? c.brand : c.borderStrong}`,
        background: primary ? c.brand : 'transparent', color: primary ? '#fff' : c.text,
        fontSize: 13, fontWeight: 500, cursor: 'pointer', flex: 'none',
      }),
      mono: {
        margin: 0, padding: '10px 12px', borderRadius: 8, border: `1px solid ${c.border}`,
        background: c.layer2, color: c.muted, fontSize: 12, lineHeight: 1.6,
        whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
      },
      alert: (bad) => ({
        padding: '9px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.6,
        border: `1px solid ${bad ? c.error : c.ok}`,
        background: bad ? 'rgba(255,80,80,0.08)' : 'rgba(80,200,120,0.08)',
        color: bad ? c.error : c.ok, fontWeight: bad ? 600 : 400,
      }),
    };

    function Toggle({ on, onClick, label, disabled }) {
      return h('div', {
        role: 'switch', 'aria-checked': !!on, 'aria-label': label, tabIndex: disabled ? -1 : 0,
        style: { ...S.toggle(!!on), opacity: disabled ? 0.55 : 1, cursor: disabled ? 'not-allowed' : 'pointer' },
        onClick: () => { if (!disabled) onClick(); },
        onKeyDown: (e) => { if (!disabled && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(); } },
      }, h('span', { style: S.knob(!!on) }));
    }
    function Row({ name, hint, children }) {
      return h('div', { style: S.row },
        h('div', { style: S.rowMain }, h('span', { style: S.rowName }, name), hint ? h('span', { style: S.hint }, hint) : null),
        children);
    }

    function Panel() {
      const [state, setState] = useState(null);
      const [draft, setDraft] = useState(null);
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);

      const load = useCallback(async () => {
        try {
          const data = await api('state');
          setState(data);
          setDraft({ ...data.settings });
          setMessage('');
        } catch (e) { setMessage(String(e?.message || e)); }
      }, []);
      useEffect(() => { load(); }, [load]);

      const set = (key, value) => setDraft((d) => (d ? { ...d, [key]: value } : d));
      const act = useCallback(async (fn) => {
        setBusy(true);
        try { await fn(); } catch (e) { setMessage(String(e?.message || e)); } finally { setBusy(false); }
      }, []);
      const save = useCallback(() => act(async () => {
        const data = await api('settings', { settings: draft });
        setState((s) => (s ? { ...s, settings: data.settings } : s));
        setDraft({ ...data.settings });
        setMessage('已保存。重载 fish-economy 插件后生效。');
      }), [act, draft]);
      const reset = useCallback(() => act(async () => {
        const data = await api('settings', { reset: true });
        setState((s) => (s ? { ...s, settings: data.settings } : s));
        setDraft({ ...data.settings });
        setMessage('已恢复默认（仍需在重载后生效）。');
      }), [act]);

      const s = draft || {};
      const num = (key, min, max) => h('input', {
        type: 'number', min, max, value: s[key] ?? '', disabled: busy,
        style: { ...S.input, ...S.num },
        onChange: (e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n >= min && n <= max) set(key, n);
        },
      });
      const bool = (key, name, hint) => h(Row, { name, hint },
        h(Toggle, { on: !!s[key], disabled: busy, label: name, onClick: () => set(key, !s[key]) }));
      const str = (key, name, hint, placeholder) => h(Row, { name, hint },
        h('input', {
          style: S.input, value: s[key] ?? '', placeholder, disabled: busy,
          onChange: (e) => set(key, e.target.value),
        }));

      return h('div', { style: S.page },
        h('div', { style: S.hero },
          h('h2', { style: S.title }, '鲸币经济'),
          h('p', { style: S.sub }, '小鱼/阿鲸与主人之间的养成戏。这里的设置与 AstrBot 版对齐；保存后重载插件生效。')),

        h('section', { style: S.card },
          h('div', { style: S.cardTitle }, '身份 · 必填'),
          h('p', { style: S.alert(s.identity?.humanIsPlaceholder !== false) },
            s.identity?.humanIsPlaceholder !== false
              ? '⚠ 主人身份当前是占位假号——不改则免债/发钱/领工资/查家底全部用不了。把下面改成你自己的平台 ID（QQ 号）。'
              : '✓ 主人身份已配置为真实 ID。'),
          str('human_idsText', '主人身份 ID', '填你的平台用户 ID（QQ 号），多个用英文逗号分隔。', '如 123456789'),
          h('p', { style: S.alert(s.identity?.fishIsPlaceholder !== false) },
            s.identity?.fishIsPlaceholder !== false
              ? '⚠ 小鱼身份当前是占位假号或空——建议改成你的鱼的平台 ID；格式 ID:fish_xiaoyu。'
              : '✓ 小鱼身份已配置。'),
          str('fish_idsText', '小鱼身份 ID', '格式：ID:钱包key，多个用英文逗号分隔。钱包 key 一般为 fish_xiaoyu。', '如 123456789:fish_xiaoyu'),
          h('p', { style: S.hint }, '★ 这里显示的是当前生效值（配置文件里的假号也会显示出来）。改完点保存 → 重载插件生效。真号写进独立 settings.json，不写进包内 config.json。')),

        h('section', { style: S.card },
          h('div', { style: S.cardTitle }, '运行开关'),
          bool('auto_settle', '每日自动结算', '到点自动发工资/零花钱。关掉则只用工具手动领。'),
          bool('meals_enabled', '饭点主动提示', '到饭点小鱼自己决定买啥、真扣钱、播报。需宿主已接饭点定时器。'),
          bool('broadcast_enabled', '购买/请客播报', '买东西或请客成功后发一条中立播报（不带金额）。需配置播报通道。')),

        h('section', { style: S.card },
          h('div', { style: S.cardTitle }, '对外形象'),
          str('owner_name', '主人称呼', '回复里的“主人”换成它，不影响账本。', '主人'),
          str('fish_name', '小鱼称呼', '回复里的“小鱼”换成它，不影响账本。', '小鱼'),
          bool('wallet_open', '钱包查看', '开启后主人问家底会报真实数字；默认关=保密。')),

        h('section', { style: S.card },
          h('div', { style: S.cardTitle }, '经济数值'),
          h(Row, { name: '每日工资', hint: '工作日进账，休息日无。' }, num('salary_per_day', 0, 1000000)),
          h(Row, { name: '每日零花钱', hint: '每天给小鱼的固定额度，也决定借款上限。' }, num('pocket_per_day', 0, 1000000)),
          h(Row, { name: '借款上限天数', hint: '上限 = 此值 × 每日零花钱。' }, num('borrow_cap_days', 1, 365)),
          h(Row, { name: '逾期锁天数', hint: '欠款超过这么多天锁消费。' }, num('overdue_lock_days', 1, 365)),
          h(Row, { name: '穷困阈值', hint: '余额低于此值算“穷”。' }, num('poor_threshold', 0, 1000000))),

        h('section', { style: S.card },
          h('div', { style: S.row },
            h('button', { type: 'button', style: S.button(true), disabled: busy, onClick: save }, '保存'),
            h('button', { type: 'button', style: S.button(false), disabled: busy, onClick: reset }, '恢复默认'),
            h('button', { type: 'button', style: S.button(false), disabled: busy, onClick: load }, '重新读取')),
          h('p', { style: S.hint }, '保存写到独立 settings.json；重载 fish-economy 插件后生效。真号/token 等敏感项不会写进包内文件。')),

        state ? h('pre', { style: S.mono }, `配置文件：${state.settingsFile || '(宿主数据目录)/fish-economy/settings.json'}`) : null,
        message ? h('p', { role: 'status', style: { ...S.hint, color: message.indexOf('已') === 0 ? c.ok : c.error, margin: 0 } }, message) : null);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.slots ?? ctx.get?.('slots');
        if (!slots?.register) return;
        slots.inject('settings.section', () => slots.register({
          name: 'settings.section',
          id: 'fish-economy',
          order: 46,
          label: '鲸币经济',
        }, () => h(Panel)));
      },
    };
  },
});
