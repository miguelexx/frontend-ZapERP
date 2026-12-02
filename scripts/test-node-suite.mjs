import { spawnSync } from "node:child_process";

const WITH_VITE_ENV_SHIM = new Set([
  "test-audio-playback-candidates.mjs",
  "test-audio-playback-recovery.mjs",
  "test-audio-recording-lifecycle.mjs",
  "test-burst-order-property.mjs",
  "test-chat-media-display.mjs",
  "test-citacao-midia.mjs",
  "test-contact-conversation-routing.mjs",
  "test-conversa-bubble.mjs",
  "test-inbound-media-no-url.mjs",
  "test-lock-card-avatar.mjs",
  "test-media-download.mjs",
  "test-mic-stream-service.mjs",
  "test-optimistic-send-glitch.mjs",
  "test-thread-media-prefetch.mjs",
  "test-upload-progress.mjs",
]);

const tests = [
  "test-atendimento-history-races.mjs",
  "test-atendimento-actions-scroll.mjs",
  "test-audio-merge.mjs",
  "test-audio-playback-candidates.mjs",
  "test-audio-playback-recovery.mjs",
  "test-audio-recording-lifecycle.mjs",
  "test-audio-stress.mjs",
  "test-burst-order-property.mjs",
  "test-chat-list-fetch-params.mjs",
  "test-chat-list-admin-scope.mjs",
  "test-chat-list-hint.mjs",
  "test-mobile-input-zoom.mjs",
  "test-preload-conversa-view.mjs",
  "test-session-runtime.mjs",
  "test-boot-primeira-pagina.mjs",
  "test-boot-permissoes-paralelas.mjs",
  "test-edit-window.mjs",
  "test-unread-and-minha-fila.mjs",
  "test-minha-fila-strict.mjs",
  "test-card-realtime-policy.mjs",
  "test-search-status-media.mjs",
  "test-cache-reconnect.mjs",
  "test-connection-status.mjs",
  "test-chat-media-display.mjs",
  "test-citacao-midia.mjs",
  "test-chat-search-prefix.mjs",
  "test-company-timezone.mjs",
  "test-ranking-gamificado.mjs",
  "test-smart-status.mjs",
  "test-followup.mjs",
  "test-importar-clientes-helpers.mjs",
  "test-image-send-edit.mjs",
  "test-foto-mobile-pipeline.mjs",
  "test-contact-conversation-routing.mjs",
  "test-conversation-boundary.mjs",
  "test-conversa-refresh-races.mjs",
  "test-conversa-bubble.mjs",
  "test-ticks-card-vs-bolha.mjs",
  "test-inbound-media-no-url.mjs",
  "test-media-update-no-notify.mjs",
  "test-conversa-composer.mjs",
  "test-conversa-escape-order.mjs",
  "test-puxar-conversa-novamente.mjs",
  "test-atendentes-regras.mjs",
  "test-file-drop.mjs",
  "test-dedupe-in-flight.mjs",
  "test-atualizar-conversa-policy.mjs",
  "test-lazy-hook-impl.mjs",
  "test-deploy-recovery-and-finalization.mjs",
  "test-inbound-media-sequence.mjs",
  "test-lock-card-avatar.mjs",
  "test-manual-retry-ui.mjs",
  "test-media-download.mjs",
  "test-media-merge.mjs",
  "test-media-refresh-dedupe.mjs",
  "test-mic-stream-service.mjs",
  "test-offline-outbox.mjs",
  "test-orcamento-frontend.mjs",
  "test-optimistic-send-glitch.mjs",
  "test-pending-timeout-watchdog.mjs",
  "test-realtime-message-order.mjs",
  "test-sequential-messages.mjs",
  "test-specialty-outbound-accept.mjs",
  "test-status-mensagem-batch.mjs",
  "test-sw-asset-cache-prune.mjs",
  "test-sw-index-fresco.mjs",
  "test-thread-media-prefetch.mjs",
  "test-upload-progress.mjs",
  "test-whapi-reconnect-qr.mjs",
];

const failures = [];

for (const testFile of tests) {
  const args = WITH_VITE_ENV_SHIM.has(testFile)
    ? ["--import", "./scripts/vite-env-shim.mjs", `./scripts/${testFile}`]
    : [`./scripts/${testFile}`];
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.status !== 0) failures.push(testFile);
}

if (failures.length) {
  console.error(`FALHA — ${failures.length}/${tests.length} scripts: ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`OK — ${tests.length}/${tests.length} scripts Node passaram.`);
}
