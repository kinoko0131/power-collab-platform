/**
 * 渲染页最小交互：展示版本与健康摘要，并验证 preload → main → agent 往返。
 *
 * 本文件不依赖 electron 或 node:*；所有能力都经 window.aster 白名单 API，
 * 失败时只展示错误码与用户可读原因。
 *
 * 作者：Sam（@sam）
 */
const HEALTH_REFRESH_MS = 5_000;

function setText(id: string, text: string): void {
  const element = document.getElementById(id);
  if (element !== null) {
    element.textContent = text;
  }
}

async function refreshVersion(): Promise<void> {
  const result = await window.aster.v1.app.getVersion();
  if (result.ok) {
    setText('version', `${result.value.version}（${result.value.buildId}）`);
    return;
  }
  setText('version', `${result.error.code}: ${result.error.message}`);
}

async function refreshHealth(): Promise<void> {
  const result = await window.aster.v1.app.health();
  if (!result.ok) {
    setText('health', `${result.error.code}: ${result.error.message}`);
    setText('agent-state', '未知');
    setText('restarts', '-');
    return;
  }
  setText('health', result.value.status);
  setText('agent-state', result.value.agent.state);
  setText('restarts', String(result.value.agent.restarts));
}

async function pingAgent(): Promise<void> {
  setText('ping-result', '调用中…');
  const result = await window.aster.v1.agent.ping();
  if (result.ok) {
    setText('ping-result', `pong · seq=${result.value.seq} · pid=${result.value.agentPid}`);
    return;
  }
  setText('ping-result', `${result.error.code}: ${result.error.message}`);
}

const pingButton = document.getElementById('ping');
if (pingButton !== null) {
  pingButton.addEventListener('click', () => {
    void pingAgent();
  });
}

void refreshVersion();
void refreshHealth();
window.setInterval(() => {
  void refreshHealth();
}, HEALTH_REFRESH_MS);
