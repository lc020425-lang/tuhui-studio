import { useId } from 'react';
import { Button, Dialog } from '../../components/studio-ui';
import type { InvocationCandidate, OnSub2ApiBound } from './invocationApi';
import { candidateAvailable, candidateIdentity, useInvocationBinding } from './useInvocationBinding';
import styles from './sub2api.module.css';

function availabilityLabel(candidate: InvocationCandidate) {
  if (candidate.status === 'expired' || candidate.reason === 'expired'
    || (candidate.expiresAt !== null && Date.parse(candidate.expiresAt) <= Date.now())) return '已过期，不可绑定';
  if (['masked', 'masked_key', 'key_masked'].includes(candidate.reason ?? '')) return '已掩码，无法绑定完整凭据';
  if (candidateAvailable(candidate)) return '当前可选择（调用能力未验证）';
  // Reasons/status from future servers are not a safe place to display raw upstream error text.
  return '不可绑定：凭据不可用、未启用或状态未确认';
}

export function InvocationBindingEditor({ disabled = false, onOpenChange, onBound }: {
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onBound?: OnSub2ApiBound;
}) {
  const editor = useInvocationBinding({ disabled, onOpenChange, onBound });
  const panelId = useId();
  return <section className={styles.panel} aria-label="Sub2API 调用绑定" aria-busy={editor.busy}>
    <header className={styles.header}>
      <div><h3>调用绑定</h3><p className={styles.muted}>按已导入的分组集中选择已有账号凭据，无需逐模型填写调用 Key。</p></div>
      {!editor.open ? <Button variant="secondary" disabled={disabled} aria-expanded={false} aria-controls={panelId}
        onClick={editor.openEditor}>配置调用绑定</Button>
        : <Button variant="secondary" disabled={editor.busy} aria-expanded={true} aria-controls={panelId}
          onClick={editor.closeEditor}>收起调用绑定</Button>}
    </header>
    {!editor.open && disabled && <p className={styles.muted}>请先完成目录操作并保存或重新读取连接配置，再打开调用绑定；不会丢弃连接草稿。</p>}
    {editor.open && <div id={panelId} className={styles.stack}>
      <p className={styles.notice}>读取候选只读访问上游，不创建凭据、不修改上游账号、额度或设置。绑定只在本地加密保存所选凭据；只有本组全部已导入供应商配置兼容时，才能绑定并启用本组模型。浏览器仅接收元数据，不接收调用 Key。</p>
      <p className={styles.muted}>读取、绑定和导入均不执行真实模型调用；调用能力未验证，看图、绘图等能力仍需逐模型确认。</p>
      <div className={styles.actions}>
        <Button variant="secondary" disabled={editor.busy} onClick={editor.reload}>重新读取绑定状态</Button>
        {(editor.phase === 'state' || editor.phase === 'candidates') && <Button variant="secondary" onClick={editor.cancelRead}>取消读取</Button>}
      </div>
      {editor.phase && <p role="status">{editor.phase === 'state' ? '正在读取本地绑定状态…'
        : editor.phase === 'candidates' ? '正在读取候选凭据元数据…' : '正在提交本地绑定；请勿重复提交…'}</p>}
      {editor.notice && <p role="status" className={styles.notice}>{editor.notice}</p>}
      {editor.error && <p role="alert" className={styles.error}>{editor.error}</p>}
      {editor.view?.groups.length === 0 && <p className={styles.muted}>暂无已导入分组。请收起绑定面板，先从目录导入模型配置。</p>}
      {editor.view && editor.view.groups.length > 0 && <div role="group" aria-label="已导入分组" className={styles.bindingGroups}>
        {editor.view.groups.map(group => <Button key={group.groupId} variant="secondary" className={styles.candidate}
          disabled={!editor.editable} aria-pressed={editor.group?.groupId === group.groupId} onClick={() => editor.changeGroup(group.groupId)}>
          <span>{group.groupName} · 分组 #{group.groupId}</span><span className={styles.muted}>{group.providers.length} 个已导入供应商 · {group.binding ? '已有本地绑定' : '尚未绑定'}</span>
        </Button>)}
      </div>}
      {editor.group && <>
        <div className={styles.selection}>
          <h4>{editor.group.groupName} · 分组 #{editor.group.groupId}</h4>
          {editor.group.binding && <p className={styles.muted}>当前绑定：{editor.group.binding.accountLabel} · {editor.group.binding.keyLabel}
            {' · '}账号 #{editor.group.binding.userId} / 凭据 #{editor.group.binding.keyId}
            {' · '}<time dateTime={editor.group.binding.boundAt}>{editor.group.binding.boundAt}</time></p>}
          <ul className={styles.providerList}>{editor.group.providers.map(provider => <li key={provider.provider}>
            <span>{provider.label} · {provider.apiProtocol} · {provider.active ? '已启用' : '未启用'} · {provider.apiKeyConfigured ? '调用 Key 已配置' : '尚无调用 Key'}</span>
            <span className={styles.muted}>{provider.models.join('、') || '暂无模型'} · {provider.compatible ? '兼容本组绑定' : '不兼容，阻止整组绑定（请检查目标地址、协议和模型配置）'}</span>
          </li>)}</ul>
        </div>
        {!editor.groupCompatible && <p role="alert" className={styles.warning}>
          {editor.group.providers.length === 0
            ? '本组没有已导入的供应商，无法绑定。请先从目录导入模型配置。'
            : '本组存在不兼容的供应商配置，整组无法绑定。请先修复已修改的目标地址、协议或模型配置，或移除受影响的配置后重新导入；完成后再重新读取绑定状态。仅重新读取不会修复这些配置。'}
        </p>}
        <Button variant="secondary" disabled={!editor.editable} loading={editor.phase === 'candidates'} onClick={editor.readCandidates}>读取候选凭据元数据</Button>
        {editor.metadata && <fieldset className={styles.bindingCandidates} disabled={!editor.editable}>
          <legend>选择账号和调用凭据（必须手动选择）</legend>
          {editor.metadata.candidates.length === 0 && <p className={styles.muted}>此分组没有候选凭据；不会自动创建或绑定其他账号。</p>}
          {editor.metadata.candidates.map(candidate => <label key={candidateIdentity(candidate)} className={styles.bindingCandidate}>
            <input type="radio" name={`${panelId}-credential`} value={candidateIdentity(candidate)}
              checked={editor.selectedId === candidateIdentity(candidate)} disabled={!editor.editable || !candidateAvailable(candidate)}
              onChange={() => editor.choose(candidate)} />
            <span className={styles.bindingMetadata}>
              <span>{candidate.accountLabel} · {candidate.keyLabel}</span>
              <span className={styles.muted}>账号 #{candidate.userId} / 凭据 #{candidate.keyId} · {candidate.role === 'admin' ? '管理员' : candidate.role === 'user' ? '普通账号' : '账号角色未确认'}</span>
              <span className={styles.muted}>{availabilityLabel(candidate)}</span>
              {candidate.expiresAt && <span className={styles.muted}>到期时间：<time dateTime={candidate.expiresAt}>{candidate.expiresAt}</time></span>}
              {candidate.restrictedIps && <span className={styles.muted}>存在 IP 限制，请核对服务器出口；不代表调用已验证。</span>}
            </span>
          </label>)}
        </fieldset>}
        <fieldset className={styles.capabilities} disabled={!editor.editable}>
          <legend>本地绑定与启用授权</legend>
          {editor.existingKeys && <>
            <p className={styles.muted}>本组已有配置的调用 Key 默认不获替换授权；只有需要替换时才单独勾选。替换授权不能解除本组的不兼容限制。</p>
            <label><input type="checkbox" checked={editor.replaceExisting} onChange={event => editor.changeReplacement(event.target.checked)} />允许替换本组已有调用 Key（单独授权）</label>
          </>}
          <label><input type="checkbox" checked={editor.confirmed} disabled={!editor.selectedId}
            onChange={event => editor.changeConfirmed(event.target.checked)} />我确认在本地绑定所选账号凭据，并启用本组全部模型</label>
        </fieldset>
        <p className={styles.muted}>提交后不会自动重试；连接中断或关闭页面不代表服务端未保存。结果未知时请先重新读取本地状态核对。</p>
        <Button disabled={!editor.canBind} loading={editor.phase === 'binding'} onClick={() => void editor.bind()}>绑定并启用本组模型</Button>
      </>}
    </div>}
    <Dialog open={Boolean(editor.discardAction)} onOpenChange={open => { if (!open) editor.continueEditing(); }}
      title="放弃未提交的调用绑定？" description="只丢弃本面板的账号、凭据选择及授权；不会更改已保存的本地绑定或上游配置。"
      footer={<><Button variant="secondary" onClick={editor.continueEditing}>继续编辑绑定</Button>
        <Button variant="danger" onClick={editor.discard}>放弃选择并继续</Button></>}>
      <p>切换分组、重新读取或收起面板前，请确认是否放弃当前选择。</p>
    </Dialog>
  </section>;
}
