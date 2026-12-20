const names = { off: 'Off', langfuse: 'Langfuse', langsmith: 'LangSmith', otlp: 'Custom OpenTelemetry' };

export function mountHealth({ container, node, button, api, onError, updateCount, openDraft, openPostHog }) {
  const root = node('div', null, 'health-panel');
  const feedback = node('p', 'Checking…', 'subtle');
  feedback.setAttribute('role', 'status');
  container.append(feedback, root);
  let busy = false, snapshot;
  async function refresh(payload) {
    if (busy || !root.isConnected) return;
    busy = true;
    root.inert = true;
    onError('');
    try {
      const data = await api('/operations', payload);
      if (!root.isConnected) return;
      snapshot = data;
      draw(data);
      feedback.textContent = 'Checked ' + new Date(data.lastCheck).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        + (payload ? ' · Saved' : ' · Local instance');
    } catch (error) {
      if (!root.isConnected) return;
      if (snapshot) draw(snapshot);
      feedback.textContent = 'Could not update health.';
      onError(error.message);
      if (!root.hasChildNodes()) root.append(button('Retry', () => refresh()));
    } finally {
      busy = false;
      root.inert = false;
    }
  }

  function draw(data) {
    const active = data.incidents.filter(a => !a.acknowledged && !a.until);
    const quiet = data.incidents.filter(a => !active.includes(a));
    const priority = ['critical', 'warning', 'reminder'];
    active.sort((a, b) => priority.indexOf(a.level) - priority.indexOf(b.level));
    updateCount(active.length);
    root.replaceChildren();
    const header = node('div', null, 'health-heading');
    header.append(node('h3', active.length ? active.length + ' to review' : 'All caught up'), button('Refresh', () => refresh()));
    root.append(header);
    const summary = node('div', null, 'health-stats');
    for (const [title, value] of [['Database', data.database ? 'Online' : 'Check'], ['AI requests', data.generations], ['AI failures', data.failures]]) {
      const item = node('div');
      item.append(node('span', title), node('strong', value));
      summary.append(item);
    }
    root.append(summary, node('small', 'AI totals since restart · ' + data.tokens.toLocaleString() + ' reported tokens', 'subtle'));

    function card(item, muted) {
      const box = node('section', null, 'incident ' + (muted ? 'quiet' : item.level));
      const status = item.until ? 'Snoozed until ' + new Date(item.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : item.acknowledged ? 'Acknowledged' : item.level;
      box.append(node('small', status), node('h4', item.title), node('p', item.detail));
      const controls = node('div', null, 'actions');
      const act = action => () => refresh({ key: item.key, since: item.since, action });
      if (item.draftId) controls.append(button('Open draft', () => openDraft(item.draftId)));
      if (muted) controls.append(button('Resume', act('resume')));
      else controls.append(button('Acknowledge', act('acknowledge')), button('Snooze 1h', act('snooze')));
      box.append(controls);
      return box;
    }
    for (const item of active) root.append(card(item, false));
    if (quiet.length) {
      const group = node('details');
      group.append(node('summary', 'Acknowledged or snoozed (' + quiet.length + ')'));
      for (const item of quiet) group.append(card(item, true));
      root.append(group);
    }
    const settings = node('section', null, 'health-settings');
    settings.append(node('h3', 'Monitoring'));
    const select = node('select');
    select.id = 'trace-destination';
    for (const name of ['off', ...data.profiles]) select.add(new Option(names[name], name));
    select.value = data.preferences.trace;
    select.disabled = data.profiles.length === 0;
    select.onchange = () => refresh({ action: 'trace', value: select.value });
    const label = node('label', 'AI traces');
    label.htmlFor = select.id;
    settings.append(label, select, node('p', data.profiles.length ? 'Model, timing and usage only. Prompts and images stay out of traces.' : 'Add a trace destination in observability.json.', 'subtle'));
    function toggle(title, action, configured) {
      const label = node('label');
      const input = node('input');
      input.type = 'checkbox';
      input.checked = !!configured && data.preferences[action];
      input.disabled = !configured;
      input.onchange = () => refresh({ action, value: input.checked });
      label.append(input, title + (configured ? '' : ' · Not configured'));
      settings.append(label);
    }
    const analytics = node('div', null, 'health-heading');
    analytics.append(node('span', 'PostHog · ' + (data.preferences.analytics ? 'On' : 'Off')),
      button(data.analyticsConfigured ? 'Manage PostHog' : 'Set up PostHog', () => openPostHog(data)));
    settings.append(analytics);
    toggle('External alerts', 'alerts', data.notifications);
    settings.append(node('p', 'In-app alerts are always on. Reminders stay here.', 'subtle'));
    for (const [title, key] of [['Prometheus metrics','metrics'],['Heartbeat','heartbeat'],['Backup checks','backup'],['Linked workspaces','federation']]) {
      const row = node('div', null, 'health-heading');
      row.append(node('span', title), node('strong', data[key] ? 'Enabled' : 'Off'));
      settings.append(row);
    }
    root.append(settings);
  }
  void refresh();
}
