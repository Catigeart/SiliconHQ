import assert from 'node:assert/strict';
import { badName } from './profile.mjs';

// Enter and leave the settings workflow list. Three duplicate ID rows allow
// us to repair one and delete another while checking the remaining identity.
export async function verifyInstanceRepair(page) {
  const action = (scope, name) => scope.getByRole('button', { name, exact: true });
  const broken = (n) =>
    page.getByRole('article', { name: new RegExp('^Smoke duplicate ' + n + ' · 第') });
  const valid = (n) => page.getByRole('article', { name: 'Smoke duplicate ' + n, exact: true });
  await action(page, '管理 Agent 实例').click();
  await action(broken(1), '修复实例').click();
  await action(broken(1), '为此项生成新 ID').click();
  const input = JSON.parse(await broken(1).getByLabel('实例配置（JSON）').inputValue());
  assert.notEqual(input.id, 'dupe');
  await action(broken(1), '保存修复').click();
  await valid(1).waitFor();
  await broken(3).waitFor();
  await action(broken(2), '删除实例').click();
  await action(broken(2), '确认删除').click();
  await valid(3).waitFor();
  assert.equal(await valid(1).count(), 1);
  assert.equal(await page.getByText('Smoke duplicate 2', { exact: true }).count(), 0);
  await action(page, '返回工作流').click();
}

export async function verifyWorkflowRepair(page) {
  const button = (name, scope) => scope.getByRole('button', { name, exact: true });
  const row = (name) =>
    page.locator('article').filter({ has: page.getByText(name, { exact: true }) });
  const invalidRow = page.locator('article').filter({ hasText: badName });
  await button('修复工作流', invalidRow).click();
  await button('移除失效的输入和退回引用', invalidRow).click();
  const json = invalidRow.getByLabel('工作流配置（JSON）');
  const corrected = await json.inputValue();
  const incompatible = JSON.parse(corrected);
  Object.assign(incompatible.steps[0], { kind: 'develop', backend: 'sihq-codex-readonly' });
  await json.fill(JSON.stringify(incompatible));
  await button('保存修复', invalidRow).click();
  await page.getByText(/保存失败.*写权限/).waitFor();
  assert.equal(await json.inputValue(), JSON.stringify(incompatible));
  await json.fill(corrected);
  await button('保存修复', invalidRow).click();
  await button('编辑', row(badName)).waitFor();
}
