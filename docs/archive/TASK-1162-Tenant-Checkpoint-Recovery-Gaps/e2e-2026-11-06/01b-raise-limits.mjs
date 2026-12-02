// The STARTER default cannot hold even its own cloned reference set (19 prompt templates against a limit of 10). Test tenant only.
import { call, unwrap, brief, state, result, superToken } from './common.mjs';
const sup = await superToken(); const s = state();
const before = unwrap(await call('GET', `/admin/entitlements/tenants/${s.tenantId}`, { token: sup }));
const g = await call('GET', `/admin/entitlements/tenants/${s.tenantId}/override`, { token: sup });
const r = await call('PUT', `/admin/entitlements/tenants/${s.tenantId}/override`, { token: sup, headers: { 'If-Match': g.headers.etag ?? '"0"' }, body: { maxPromptTemplates: 100, maxWorkflowDefinitions: 20, maxUsers: 50, maxApiKeys: 10 } });
console.log('override', r.status, r.status >= 300 ? brief(r) : '');
const after = unwrap(await call('GET', `/admin/entitlements/tenants/${s.tenantId}`, { token: sup }));
const q = (x) => x.quantities.filter((k) => ['users', 'promptTemplates', 'workflowDefinitions', 'apiKeys'].includes(k.key)).map((k) => `${k.key} ${k.used}/${k.limit}`);
console.log(q(after).join(' | '));
result('01b-limits', { plan: before.plan, before: q(before), after: q(after) });
