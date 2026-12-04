// Office life settings: the gear popover checkbox "Office life (idle staff)" (id: life-on). The choice is kept in
// localStorage (argent.life) by Life.setEnabled. It switches the idle residents and the work chatter together.
export function mountLifeSettings(life, workChat, $) {
  const on = $('life-on');
  if (!on) return;
  on.checked = life.enabled;
  on.addEventListener('change', () => { life.setEnabled(on.checked); workChat.setEnabled(on.checked); });
}
