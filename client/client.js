// Engram — browser half (package dsh-engram; entry id dshmem).
//
// Hand-authored client bundle in the DSH module-loader factory format:
// `window.__ModuleLoader__.load({ id, factory })`. The factory receives the
// module-table `require`, so only shell-externalized modules may be imported
// (react / react/jsx-runtime are in the static table).
//
// One card on the Engram bundle page (Plugins → Engram → 配置) edits the same
// settings namespace the host plugin registers, through the shell's
// `configForms` service. Secret fields are write-only: the form receives
// `vector.apiKey` only as "set / not set", never as text.
window.__ModuleLoader__.load({
  id: 'dshmem',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    var react = require('react');

    var NS = 'dshmem';
    var h = react.createElement;

    var zh = {
      title: 'Engram · 记忆参数',
      intro: '这些值写回当前 profile 的插件配置；保存后在重新加载插件或重启 DSH 时生效。',
      base: '召回与预算',
      vector: '向量召回（可选）',
      autoRecall: '自动注入记忆',
      autoProfile: '注入稳定偏好与项目决策',
      profileTopK: '稳定记忆条数',
      profileTokens: '稳定记忆 token 预算',
      profileMinScore: '稳定记忆最低相关度（0–1）',
      autoRecallMinScore: '注入阈值（0–1）',
      injectTopK: '最多注入条数',
      injectTokens: '注入 token 预算',
      firstHitChars: '首条正文字符上限',
      firstHitRatio: '首条预算占比（0.05–1）',
      stubChars: '摘要降级长度（字符，0 关闭）',
      discloseTruncation: '披露未展示条目',
      scoreDecay: '边际效用门限（0 关闭）',
      tokenCalibration: 'token 估算校准（0.3–1.5）',
      readOnly: '只读模式',
      maxContentChars: '单条正文上限（字符）',
      maxRecordsPerScope: '单分区记忆上限',
      vectorEnabled: '启用向量召回',
      baseUrl: '兼容端点（含 /v1）',
      model: '嵌入模型',
      apiKey: 'API 密钥',
      apiKeySet: '已设置，留空保持不变',
      apiKeyUnset: '未设置',
      apiKeyClear: '清除密钥',
      apiKeyFile: '密钥文件路径',
      apiKeyEnv: '密钥环境变量名',
      maxCandidates: '每次最多嵌入条数',
      timeoutMs: '向量请求超时（毫秒）',
      minScore: '最低相似度（0–1）',
      save: '保存',
      saving: '保存中…',
      saved: '已保存，重启后生效',
      failed: '保存失败',
      unavailable: '当前 profile 不可写，或该插件未注册设置命名空间。',
      loading: '正在读取配置…',
      modified: '有未保存的修改',
      restart: '改动在重启 DSH 后生效。',
      memoryView: '记忆视图',
      viewRecords: '条',
      viewClean: '无降级',
      viewDiagnostics: '诊断',
    };

    var en = {
      title: 'Engram · memory settings',
      intro: 'These values are written back to the profile plugin configuration; they apply when the plugin reloads or DSH restarts.',
      base: 'Recall and budget',
      vector: 'Vector recall (optional)',
      autoRecall: 'Inject memories automatically',
      autoProfile: 'Inject stable preferences and project decisions',
      profileTopK: 'Stable memory count',
      profileTokens: 'Stable memory token budget',
      profileMinScore: 'Stable memory relevance floor (0–1)',
      autoRecallMinScore: 'Injection threshold (0–1)',
      injectTopK: 'Maximum injected records',
      injectTokens: 'Injection token budget',
      firstHitChars: 'First hit body cap (characters)',
      firstHitRatio: 'First hit budget share (0.05–1)',
      stubChars: 'Stub length when a body does not fit (0 disables)',
      discloseTruncation: 'Disclose omitted records',
      scoreDecay: 'Marginal-utility gate (0 disables)',
      tokenCalibration: 'Token estimate calibration (0.3–1.5)',
      readOnly: 'Read-only mode',
      maxContentChars: 'Body limit (characters)',
      maxRecordsPerScope: 'Records per partition',
      vectorEnabled: 'Enable vector recall',
      baseUrl: 'Compatible endpoint (with /v1)',
      model: 'Embedding model',
      apiKey: 'API key',
      apiKeySet: 'Set; leave blank to keep',
      apiKeyUnset: 'Not set',
      apiKeyClear: 'Clear key',
      apiKeyFile: 'Key file path',
      apiKeyEnv: 'Key environment variable',
      maxCandidates: 'Records embedded per recall',
      timeoutMs: 'Vector request timeout (ms)',
      minScore: 'Minimum similarity (0–1)',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved; restart to apply',
      failed: 'Save failed',
      unavailable: 'This profile is not writable, or the plugin has no settings namespace.',
      loading: 'Reading configuration…',
      modified: 'Unsaved changes',
      restart: 'Changes apply after DSH restarts.',
      memoryView: 'Memory view',
      viewRecords: 'items',
      viewClean: 'clean',
      viewDiagnostics: 'diagnostics',
    };

    var FIELD_GROUPS = [
      {
        key: 'base',
        fields: [
          { path: ['autoRecall'], label: 'autoRecall', type: 'boolean' },
          { path: ['autoProfile'], label: 'autoProfile', type: 'boolean' },
          { path: ['profileTopK'], label: 'profileTopK', type: 'number', min: 1, max: 10 },
          { path: ['profileTokens'], label: 'profileTokens', type: 'number', min: 0, max: 512 },
          { path: ['profileMinScore'], label: 'profileMinScore', type: 'number', step: 0.01, min: 0, max: 1 },
          { path: ['autoRecallMinScore'], label: 'autoRecallMinScore', type: 'number', step: 0.01, min: 0, max: 1 },
          { path: ['injectTopK'], label: 'injectTopK', type: 'number', min: 1, max: 20 },
          { path: ['injectTokens'], label: 'injectTokens', type: 'number', min: 0, max: 8192 },
          { path: ['firstHitChars'], label: 'firstHitChars', type: 'number', min: 120, max: 4000 },
          { path: ['firstHitRatio'], label: 'firstHitRatio', type: 'number', step: 0.05, min: 0.05, max: 1 },
          { path: ['stubChars'], label: 'stubChars', type: 'number', min: 0, max: 200 },
          { path: ['discloseTruncation'], label: 'discloseTruncation', type: 'boolean' },
          { path: ['scoreDecay'], label: 'scoreDecay', type: 'number', step: 0.05, min: 0, max: 0.95 },
          { path: ['tokenCalibration'], label: 'tokenCalibration', type: 'number', step: 0.05, min: 0.3, max: 1.5 },
          { path: ['readOnly'], label: 'readOnly', type: 'boolean' },
          { path: ['maxContentChars'], label: 'maxContentChars', type: 'number', min: 16, max: 8000 },
          { path: ['maxRecordsPerScope'], label: 'maxRecordsPerScope', type: 'number', min: 1, max: 100000 },
        ],
      },
      {
        key: 'vector',
        fields: [
          { path: ['vector', 'enabled'], label: 'vectorEnabled', type: 'boolean' },
          { path: ['vector', 'baseUrl'], label: 'baseUrl', type: 'text' },
          { path: ['vector', 'model'], label: 'model', type: 'text' },
          { path: ['vector', 'apiKey'], label: 'apiKey', type: 'secret' },
          { path: ['vector', 'apiKeyFile'], label: 'apiKeyFile', type: 'text' },
          { path: ['vector', 'apiKeyEnv'], label: 'apiKeyEnv', type: 'text' },
          { path: ['vector', 'maxCandidates'], label: 'maxCandidates', type: 'number', min: 1, max: 5000 },
          { path: ['vector', 'timeoutMs'], label: 'timeoutMs', type: 'number', min: 100, max: 30000 },
          { path: ['vector', 'minScore'], label: 'minScore', type: 'number', step: 0.01, min: 0, max: 1 },
        ],
      },
    ];

    var inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '6px 8px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-surface-l1, transparent)',
      color: 'var(--dsw-alias-label-primary)',
      font: 'inherit',
      fontSize: 13,
    };
    var labelStyle = { display: 'block', fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', marginBottom: 4 };
    var rowStyle = { display: 'flex', flexDirection: 'column', gap: 2 };
    var gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 };
    var groupStyle = { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 14 };
    var headingStyle = { margin: '14px 0 0', fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' };
    var hintStyle = { margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' };
    var buttonStyle = {
      padding: '6px 14px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-state-business-primary, #4f46e5)',
      color: '#fff',
      font: 'inherit',
      fontSize: 13,
      cursor: 'pointer',
    };

    /** Read one nested value. */
    function readPath(value, path) {
      let current = value;
      for (const key of path) {
        if (current === null || typeof current !== 'object') return undefined;
        current = current[key];
      }
      return current;
    }

    /** Write one nested value into a draft clone. */
    function writePath(draft, path, next) {
      let current = draft;
      for (let index = 0; index < path.length - 1; index += 1) {
        const key = path[index];
        if (current[key] === null || typeof current[key] !== 'object') current[key] = {};
        current = current[key];
      }
      current[path[path.length - 1]] = next;
    }

    function samePath(path, other) {
      return path.length === other.length && path.every((key, index) => key === other[index]);
    }

    /** The settings card. */
    function SettingsCard(props) {
      const t = props.t;
      const form = props.form;
      const mirror = props.mirror;
      const snapshot = react.useSyncExternalStore(
        react.useCallback(listener => form.subscribe(listener), [form]),
        react.useCallback(() => form.getSnapshot(), [form]),
      );
      const mirrorSnapshot = react.useSyncExternalStore(
        react.useCallback(listener => mirror.subscribe(listener), [mirror]),
        react.useCallback(() => mirror.getSnapshot(), [mirror]),
      );
      const namespaceView = mirrorSnapshot.view?.namespaces?.find(view => view.ns === NS);
      const secretSet = namespaceView?.secrets?.some(secret => secret.path.join('.') === 'vector.apiKey' && secret.set === true) === true;
      const [draft, setDraft] = react.useState(null);
      const [saving, setSaving] = react.useState(false);
      const [notice, setNotice] = react.useState(null);
      const [secretCleared, setSecretCleared] = react.useState(false);

      react.useEffect(() => {
        if (snapshot.status === 'ready' && (draft === null || snapshot.revision === undefined)) {
          setDraft(JSON.parse(JSON.stringify(snapshot.value ?? {})));
        }
      }, [snapshot.status, snapshot.revision, snapshot.value, draft]);

      if (snapshot.status === 'loading') return h('p', { style: hintStyle }, t('loading'));
      if (snapshot.status !== 'ready') return h('p', { style: hintStyle }, t('unavailable'));

      const value = draft ?? snapshot.value ?? {};
      const changed = [];
      for (const group of FIELD_GROUPS) {
        for (const field of group.fields) {
          if (field.type === 'secret') continue;
          const current = readPath(snapshot.value ?? {}, field.path);
          const next = readPath(value, field.path);
          if (JSON.stringify(current) !== JSON.stringify(next)) changed.push({ field, value: next });
        }
      }
      const secretDraft = readPath(value, ['vector', 'apiKey']);
      const dirty = changed.length > 0 || secretCleared || (typeof secretDraft === 'string' && secretDraft !== '');

      const update = (field, next) => {
        setDraft(current => {
          const copy = JSON.parse(JSON.stringify(current ?? snapshot.value ?? {}));
          writePath(copy, field.path, next);
          return copy;
        });
        setNotice(null);
      };

      const save = async () => {
        setSaving(true);
        setNotice(null);
        try {
          const ops = changed.map(entry => ({ op: 'set', path: entry.field.path, value: entry.value }));
          if (typeof secretDraft === 'string' && secretDraft !== '') {
            ops.push({ op: 'set', path: ['vector', 'apiKey'], value: secretDraft });
          }
          if (secretCleared) ops.push({ op: 'unset', path: ['vector', 'apiKey'] });
          const ok = ops.length === 0 ? true : await form.mutate(ops, snapshot.revision);
          if (!ok) {
            setNotice({ kind: 'error', text: t('failed') });
            return;
          }
          setSecretCleared(false);
          if (draft !== null) setDraft({ ...draft, vector: { ...(draft.vector ?? {}), apiKey: '' } });
          setNotice({ kind: 'ok', text: t('saved') });
        } catch (error) {
          setNotice({ kind: 'error', text: `${t('failed')}: ${error instanceof Error ? error.message : String(error)}` });
        } finally {
          setSaving(false);
        }
      };

      const renderField = field => {
        const id = `dshmem-${field.path.join('-')}`;
        const current = readPath(value, field.path);
        const label = t(field.label);
        if (field.type === 'boolean') {
          return h('label', { key: id, style: { ...rowStyle, flexDirection: 'row', alignItems: 'center', gap: 8 } },
            h('input', {
              id,
              type: 'checkbox',
              checked: current === true,
              onChange: event => update(field, event.target.checked),
            }),
            h('span', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, label));
        }
        if (field.type === 'secret') {
          const set = secretSet;
          return h('div', { key: id, style: rowStyle },
            h('label', { htmlFor: id, style: labelStyle }, `${label}${set ? ` · ${t('apiKeySet')}` : ` · ${t('apiKeyUnset')}`}`),
            h('input', {
              id,
              type: 'password',
              autoComplete: 'new-password',
              value: typeof current === 'string' ? current : '',
              placeholder: set ? '********' : '',
              style: inputStyle,
              onChange: event => {
                setSecretCleared(false);
                update(field, event.target.value);
              },
            }),
            set
              ? h('button', {
                type: 'button',
                onClick: () => {
                  setSecretCleared(true);
                  update(field, '');
                },
                style: { alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, marginTop: 4, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', textDecoration: 'underline' },
              }, t('apiKeyClear'))
              : null);
        }
        return h('div', { key: id, style: rowStyle },
          h('label', { htmlFor: id, style: labelStyle }, label),
          h('input', {
            id,
            type: field.type === 'number' ? 'number' : 'text',
            value: current === undefined || current === null ? '' : String(current),
            step: field.step,
            min: field.min,
            max: field.max,
            style: inputStyle,
            onChange: event => update(field, field.type === 'number'
              ? (event.target.value === '' ? 0 : Number(event.target.value))
              : event.target.value),
          }));
      };

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 760 } },
        h('h3', { style: { margin: 0, fontSize: 16, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t('title')),
        h('p', { style: hintStyle }, t('intro')),
        FIELD_GROUPS.map(group => h('section', { key: group.key, style: groupStyle },
          h('h4', { style: { ...headingStyle, marginTop: 0 } }, t(group.key)),
          h('div', { style: gridStyle }, group.fields.map(renderField)))),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 } },
          h('button', {
            type: 'button',
            style: { ...buttonStyle, opacity: !dirty || saving || snapshot.writable === false ? 0.5 : 1 },
            disabled: !dirty || saving || snapshot.writable === false,
            onClick: () => { void save(); },
          }, saving ? t('saving') : t('save')),
          dirty ? h('span', { style: hintStyle }, t('modified')) : null,
          notice !== null
            ? h('span', { style: { ...hintStyle, color: notice.kind === 'error' ? 'var(--dsw-alias-state-error-primary, #dc2626)' : 'var(--dsw-alias-label-tertiary)' } }, notice.text)
            : null),
        h('p', { style: hintStyle }, t('restart')));
    }

    /** Pick the view envelope out of an event or message list, if one is there. */
    function viewFromList(value) {
      if (!Array.isArray(value)) return null;
      let found = null;
      for (const item of value) {
        if (item === null || typeof item !== 'object') continue;
        const data = item.type === 'user/message' && item.data !== null && typeof item.data === 'object' ? item.data : item;
        const source = data.source;
        if (source !== null && typeof source === 'object' && source.kind === 'dshmem' && source.view !== undefined) found = source.view;
      }
      return found;
    }

    /**
     * Find the memory view a turn carried. The turn-tail owner is not part of
     * this plugin's API, so several documented shapes are accepted and a
     * missing one simply renders nothing instead of throwing inside the row.
     */
    function readMemoryView(props) {
      const candidates = [
        props?.view,
        props?.memoryView,
        props?.session?.view,
        viewFromList(props?.events),
        viewFromList(props?.messages),
        viewFromList(props?.session?.events),
        viewFromList(props?.session?.session?.events),
        viewFromList(props?.session?.messages),
        viewFromList(props?.turn?.events),
      ];
      for (const candidate of candidates) {
        if (candidate !== null && typeof candidate === 'object') return candidate;
      }
      return null;
    }

    /** Reduce a view envelope to the numbers and codes the row shows. */
    function summarizeMemoryView(view) {
      const layers = Array.isArray(view.layers) ? view.layers : [];
      const diagnostics = Array.isArray(view.diagnostics) ? view.diagnostics : [];
      return {
        records: layers.reduce((sum, layer) => sum + (Number(layer?.records) || 0), 0),
        used: Number(view.used) || 0,
        limit: Number(view.limit) || 0,
        diagnostics,
      };
    }

    var inject = ['slots', 'locale', 'configForms'];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dshmem: dictionaries');
      const t = ctx.locale.bind(NS);
      const form = ctx.configForms.get(NS);
      const mirror = ctx.configForms.describe();
      const renderCard = (props) => {
        const translate = typeof props?.t === 'function' ? props.t : t;
        if (props?.view === 'summary') return translate('intro');
        return h(SettingsCard, { t: translate, form, mirror });
      };
      ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
        { name: 'plugins.bundle.config', key: NS },
        renderCard,
      )), 'dshmem: bundle configuration card');
      ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
        { name: 'plugins.row.config', key: `${NS}#${NS}` },
        renderCard,
      )), 'dshmem: row configuration card');
      const MemoryViewTail = props => {
        const translate = typeof props?.t === 'function' ? props.t : t;
        const view = readMemoryView(props);
        if (view === null) return null;
        const summary = summarizeMemoryView(view);
        const head = [translate('memoryView'), `${summary.records} ${translate('viewRecords')}`, `${summary.used}/${summary.limit} tokens`].join(' · ');
        return h('div', {
          style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', margin: '2px 0' },
          title: summary.diagnostics.length === 0 ? translate('viewClean') : summary.diagnostics.join(', '),
        },
          h('span', null, head),
          summary.diagnostics.length === 0
            ? null
            : h('span', { style: { color: 'var(--dsw-alias-state-warning-primary, #b45309)' } },
              `${translate('viewDiagnostics')}: ${summary.diagnostics.join(', ')}`));
      };
      ctx.effect(() => {
        try {
          return ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
            { name: 'conversation.chat.turnTail', id: 'dshmem-turn-view', order: 90 },
            MemoryViewTail,
          ));
        } catch {
          // Older shells may not declare the turn-tail slot; the card still works.
          return () => {};
        }
      }, 'dshmem: turn memory view');
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
