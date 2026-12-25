export const kbLayoutUtilityStyles = `
/* Scoped zero-drift pixel layout utilities */
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-row { display: flex; align-items: center; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-between { display: flex; align-items: center; justify-content: space-between; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-col { display: flex; flex-direction: column; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-wrap { flex-wrap: wrap; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-4 { gap: 4px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-6 { gap: 6px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-8 { gap: 8px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-10 { gap: 10px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-12 { gap: 12px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-minw0 { min-width: 0; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-shrink0 { flex-shrink: 0; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-5 { margin-top: 5px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-6 { margin-top: 6px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-8 { margin-top: 8px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-10 { margin-top: 10px; }

.kb-fullpage .kb-voice-chip-row,
.kb-qam .kb-voice-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.kb-fullpage .kb-voice-test-banner {
  margin-top: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 11px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.kb-fullpage .kb-voice-test-banner.is-ok {
  border-color: rgba(80, 227, 164, 0.45);
  color: #b7f8da;
}
.kb-fullpage .kb-voice-test-banner.is-err {
  border-color: rgba(255, 110, 105, 0.5);
  color: #ffd0ce;
}
`;
