(() => {
  const CANONICAL = ['Backlog', 'In Progress', 'Done', 'Stash'];
  // Same rule as the server: a project name is a folder name, not a path.
  // Legacy builds saved full paths as tabs; only the folder name is usable.
  const PROJECT_NAME_RE = /^[\p{L}\p{N}_-]+$/u;
  function normalizeTabName(name) {
    const raw = String(name || '').trim();
    if (PROJECT_NAME_RE.test(raw)) return raw;
    const base = raw.split(/[\\/]/).filter(Boolean).pop() || '';
    return PROJECT_NAME_RE.test(base) ? base : '';
  }
  const $ = (s) => document.querySelector(s);
  const boardEl = $('#board');
  const searchEl = $('#search');
  const searchCountEl = $('#search-count');
  const searchClearEl = $('#search-clear');
  const connEl = $('#conn');
  const noticeEl = $('#notice');
  const tabList = $('#tab-list');
  const tabsToggleEl = $('#tabs-toggle');
  const tabsResizeEl = $('#tabs-resize');
  const tabsActiveNameEl = $('#tabs-active-name');
  const projectsModal = $('#projects-modal');
  const projectsList = $('#projects-list');
  const projectsError = $('#projects-error');
  const confirmModal = $('#confirm-modal');
  const confirmMessage = $('#confirm-message');
  const confirmOk = $('#confirm-ok');
  const confirmCancel = $('#confirm-cancel');
  const createModal = $('#create-modal');
  const createForm = $('#create-form');
  const createName = $('#create-name');
  const createError = $('#create-error');
  const settingsModal = $('#settings-modal');
  const taskModal = $('#task-modal');
  const taskText = $('#task-text');
  const taskChips = $('#task-chips');
  const taskAddBtn = $('#task-add');
  const taskModalTitle = $('#task-modal-title');
  const taskDialog = taskModal.querySelector('.dialog');

  let tabs = [];
  let projectName = '';  // active tab's project name
  let es = null;
  let drag = null;
  let crossMove = null; // pending cross-project move: { sourceProject, sourceSection, sourceIndex, text }
  let lastDragEnd = 0;
  let mutationInFlight = 0;  // posts awaiting a response: rendered indices are stale until they clear
  let lastMutationClick = 0; // cooldown so a double-click cannot fire a card mutation twice
  let boardRev = '';         // rev of the board currently on screen; echoed with every mutation
  let loadSeq = 0;       // guards against stale fetches when switching tabs
  let failedLoad = null; // copy of a failed load: { project, message } for Retry
  let pendingBoard = null; // external SSE update deferred while the task modal is open
  let addSection = '';   // section the open add-task modal will write to
  let editTarget = null; // { section, index, raw } while the modal edits a card, null when adding
  let tabDragIdx = null;   // index of the tab being dragged
  let settingsBootId = ''; // boot id of the server that rendered the settings
  const SETTINGS_TABS = [
    { id: 'general', label: 'General' },
    { id: 'theme', label: 'Theme' },
    { id: 'lan', label: 'Lan' },
    { id: 'system', label: 'System' },
    { id: 'about', label: 'About' },
  ];
  const THEMES = {
    dark: { label: 'Dark', vars: { '--bg': '#0f1115', '--panel': '#171a21', '--card': '#1e222b', '--card-hover': '#232833', '--border': '#2a2f3a', '--text': '#e6e9ef', '--muted': '#8b93a3', '--accent': '#4f8cff' } },
    light: { label: 'Light', vars: { '--bg': '#eef1f6', '--panel': '#ffffff', '--card': '#ffffff', '--card-hover': '#f2f4f9', '--border': '#d8dee8', '--text': '#1b2333', '--muted': '#5a6375', '--accent': '#2f6fdd' } },
  };
  let settingsTab = 'general';
  let settingsView = null; // last loaded server settings, kept for tab switches back to General
  let themeId = 'dark';
  let tabsPos = 'top'; // 'top' | 'left': project tabs strip placement
  let tabsCollapsed = false; // left rail collapsed to the toggle button
  const TABS_WIDTH_DEFAULT = 232;
  const TABS_WIDTH_MIN = 160;
  const TABS_WIDTH_MAX = 480;
  let tabsWidth = TABS_WIDTH_DEFAULT; // left rail width in px

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tagsOf = (text) => text.match(/@[\w:-]+/g) || [];
  const PRIO_TAG = /^@(high|mid|medium|low)$/;
  // Устаревшие служебные теги времени: доски старых версий хранили их в
  // строке задачи. Новые метки не пишутся, старые не показываются.
  const SYS_TAG_RE = /@(?:created|edited):\S*/g;
  const stripTags = (text) => text.replace(SYS_TAG_RE, '').replace(/@[\w:-]+/g, '').replace(/\s+/g, ' ').trim();
  const stripSysTags = (text) => text.replace(SYS_TAG_RE, '').replace(/\s+/g, ' ').trim();
  const tabName = (f) => {
    const parts = f.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || f;
  };

  // A double-click would send the same delete/priority twice against stale
  // indices: block while any request is open and for a short cooldown after
  // the previous card mutation.
  function cardMutationBlocked() {
    return mutationInFlight > 0 || Date.now() - lastMutationClick < 250;
  }

  // Shared fetch: parse the JSON body and, when the response is not ok,
  // throw an Error carrying the server message plus status/body so callers
  // can special-case (post handles 409 this way).
  function api(url, opts, failMsg) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    return fetch(url, { ...(opts || {}), signal: controller.signal })
      .then((r) => r.json().then((body) => {
        if (!r.ok) {
          const err = new Error(body.error || failMsg);
          err.status = r.status;
          err.body = body;
          throw err;
        }
        return body;
      }))
      .finally(() => clearTimeout(timer));
  }

  function post(body) {
    const project = projectName; // a tab switch must not retarget this action
    mutationInFlight++;
    const send = (rev, retried) => api('/api/board', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, project, rev }),
    }, 'request failed').then((j) => {
      if (projectName !== project) return;
      if (retried) noticeEl.hidden = true;
      return render(j);
    }).catch((err) => {
      if (projectName !== project) return;
      if (err.status === 409 && err.body && err.body.board) {
        // someone else (agent, editor, other tab) changed the file since this
        // board was rendered: show their version instead of writing blind,
        // and say the action was refused
        render(err.body.board);
        // creating a card while the file moved: adopt the fresh board and
        // retry the add once with the new rev instead of dropping the text
        if (body.action === 'add' && !retried) {
          return send(err.body.board.rev, true);
        }
        notice('Board changed elsewhere — your action was not applied', true);
        return;
      }
      notice(err.message, true);
      throw err;
    });
    return send(boardRev, false).finally(() => { mutationInFlight--; });
  }

  let noticeTimer = 0;
  function notice(text, isError, sticky) {
    noticeEl.hidden = false;
    noticeEl.textContent = text;
    noticeEl.classList.toggle('error', !!isError);
    noticeEl.setAttribute('role', isError ? 'alert' : 'status');
    noticeEl.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    clearTimeout(noticeTimer);
    // a notice fades after 3s — except a sticky error: after a failed load
    // the board stays empty, so its reason must stay on screen too
    if (!(isError && sticky)) noticeTimer = setTimeout(() => { noticeEl.hidden = true; }, 3000);
  }

  // ---------- tabs ----------

  function saveTabs() {
    localStorage.setItem('tb-tabs', JSON.stringify(tabs));
  }

  function renderTabs() {
    tabList.innerHTML = tabs.map((t, i) =>
      '<button class="tab' + (t.name === projectName ? ' active' : '') + '" data-i="' + i +
      '" draggable="true" title="' + esc(t.path) + '"' +
      (t.name === projectName ? ' aria-current="page"' : '') +
      '><span class="name">' + esc(t.name) +
      '</span></button>'
    ).join('');
    tabsActiveNameEl.textContent = projectName;
  }

  // Slot in the strip the dragged tab would land on, judged by the middle
  // of every tab along the strip's axis; the slot is the index before the
  // tab it points at.
  function tabSlotAt(x, y) {
    const vertical = tabsPos === 'left';
    const els = [...tabList.querySelectorAll('.tab')];
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      const before = vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2;
      if (before) return i;
    }
    return els.length;
  }

  function markTabSlot(slot) {
    const els = [...tabList.querySelectorAll('.tab')];
    els.forEach((el, i) => {
      el.classList.toggle('drop-before', slot === i);
      el.classList.toggle('drop-last', slot === els.length && i === els.length - 1);
    });
  }

  function clearTabSlot() {
    [...tabList.querySelectorAll('.tab')].forEach((el) =>
      el.classList.remove('drop-before', 'drop-last'));
  }

  function activate(i) {
    if (!tabs.length) {
      renderEmpty();
      return;
    }
    if (i < 0 || i >= tabs.length) i = 0;
    projectName = tabs[i].name;
    saveTabs();
    try { localStorage.setItem('tb-active-project', projectName); } catch {}
    renderTabs();
    connEl.hidden = false;
    document.title = projectName + ' — Task Board';

    loadBoard();
  }

  // One load request for activate() and for the Retry button. A failure is
  // its own state — project, reason and Retry — because the generic empty
  // state would claim "No project open" while a project is open, just
  // unreachable, and it would drop the reason.
  function loadBoard() {
    const seq = ++loadSeq;
    if (es) { es.close(); es = null; }
    connEl.classList.replace('on', 'off');
    const u = new URL(location.href);
    u.searchParams.set('project', projectName);
    history.replaceState(null, '', u);

    api('/api/board?project=' + encodeURIComponent(projectName),
      undefined, 'request failed')
      .then((j) => {
        if (seq !== loadSeq) return;
        failedLoad = null;
        // a successful load clears the sticky error notice
        noticeEl.hidden = true;
        noticeEl.classList.remove('error');
        render(j);
        connect();
        // Finish a cross-project drag: the tab switch just completed, so add
        // the dragged card to this project and remove it from the source one.
        if (crossMove && crossMove.sourceProject !== projectName) {
          const move = crossMove;
          crossMove = null;
          const targetSection = (j.sections && j.sections[0] && j.sections[0].name) || 'Backlog';
          post({ action: 'add', section: targetSection, text: move.text }).catch(() => {});
          api('/api/board?project=' + encodeURIComponent(move.sourceProject), undefined, 'request failed')
            .then((b) => api('/api/board', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'delete',
                section: move.sourceSection,
                index: move.sourceIndex,
                project: move.sourceProject,
                rev: b.rev,
              }),
            }, 'request failed')).catch(() => {});
        }
      })
      .catch((err) => {
        if (seq !== loadSeq) return;
        // the project failed to load (folder gone, server error): the board
        // must not keep showing the previous project's cards
        // "project not found" means the folder is gone for good: besides
        // Retry the tab offers to recreate the project or to close itself.
        failedLoad = {
          project: projectName,
          message: err.message,
          notFound: err.status === 400 && /^project not found/.test(err.message),
        };
        renderFailed();
        crossMove = null;
        notice('Failed to load ' + projectName + ': ' + err.message, true, true);
      });
  }

  function renderFailed() {
    searchEl.value = '';
    clearSearchHighlight();
    // A gone folder gets two extra ways out: recreate the project (a fresh
    // canonical TODO.md, the tab stays) or close the tab. Any other failure
    // (server error, bad name) keeps Retry alone — recreating would not help.
    const extra = failedLoad.notFound
      ? '<div class="failed-actions">' +
        '<button id="recreate-project" type="button">Create project</button>' +
        '<button id="close-failed-tab" class="ghost" type="button">Close tab</button>' +
        '</div>'
      : '';
    boardEl.innerHTML =
      '<div class="empty failed"><p>Failed to load ' + esc(failedLoad.project) + '</p>' +
      '<p class="reason">' + esc(failedLoad.message) + '</p>' +
      '<button id="retry-load" type="button">Retry</button>' + extra + '</div>';
  }

  function addProjectTab(project) {
    // project: { name, path, isGlobal }
    const existing = tabs.findIndex((t) => t.name === project.name);
    if (existing >= 0) {
      // Already a tab, ensure it matches current path (in case of rename)
      tabs[existing].path = project.path;
      activate(existing);
    } else {
      tabs.push({ name: project.name, path: project.path });
      activate(tabs.length - 1);
    }
  }

  function doCloseTab(i) {
    tabs.splice(i, 1);
    const wasActive = !tabs.some((t) => t.name === projectName);
    if (!tabs.length) {
      projectName = '';
      saveTabs(); // a closed tab is not saved, so reload cannot restore it
      loadSeq++;
      if (es) { es.close(); es = null; }
      connEl.classList.replace('on', 'off');
      const u = new URL(location.href);
      u.searchParams.delete('project');
      history.replaceState(null, '', u);
      renderTabs();
      renderEmpty();
      noticeEl.hidden = true;
      return;
    }
    saveTabs();
    if (wasActive) activate(Math.min(i, tabs.length - 1));
    else renderTabs();
  }

  function renderEmpty() {
    searchEl.value = '';
    clearSearchHighlight();
    connEl.hidden = true; // no project, no connection to show
    boardEl.innerHTML =
      '<div class="empty"><p>No project open</p>' +
      '<button id="empty-add">+ Open a project folder</button></div>';
  }

  // ---------- modal a11y ----------
  const modalStack = [];
  function trapFocus(e, container) {
    if (e.key !== 'Tab') return;
    const focusable = [...container.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )].filter((el) => el.offsetParent !== null || container === el);
    if (!focusable.length) { e.preventDefault(); return; }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  }
  function openModal(modal, focusEl) {
    const opener = document.activeElement;
    modal.hidden = false;
    modal.removeAttribute('hidden');
    modalStack.push({ modal, opener });
    setTimeout(() => (focusEl || modal.querySelector('button, input, [href]'))?.focus(), 0);
  }
  function closeModal(modal) {
    const i = modalStack.findIndex((m) => m.modal === modal);
    const entry = i >= 0 ? modalStack.splice(i, 1)[0] : null;
    modal.hidden = true;
    modal.setAttribute('hidden', '');
    if (entry && entry.opener && entry.opener.focus) entry.opener.focus();
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && modalStack.length) {
      trapFocus(e, modalStack[modalStack.length - 1].modal.querySelector('.dialog') || modalStack[modalStack.length - 1].modal);
    }
  });

  // ---------- projects modal ----------

  function projectsErrorShow(text) {
    projectsError.hidden = !text;
    projectsError.textContent = text || '';
  }

  async function loadProjects() {
    try {
      const j = await api('/api/projects', undefined, 'cannot list projects');
      projectsList.innerHTML = j.projects.map((p) => {
        const hasTab = tabs.some((t) => t.name === p.name);
        const checked = hasTab ? ' checked' : '';
        return '<label class="proj-row">' +
          '<input type="checkbox" data-project="' + esc(p.name) + '"' + checked + '>' +
          '<span class="proj-name' + (p.isGlobal ? ' global' : '') + '">' + esc(p.name) + '</span>' +
          (p.isGlobal ? '<span class="badge">global</span>' : '') +
          '<button class="delete-project" title="Delete project" aria-label="Delete project" data-project="' + esc(p.name) + '">x</button>' +
          '</label>';
      }).join('');
      projectsErrorShow('');
    } catch (err) {
      projectsErrorShow(err.message);
    }
  }

  function openCreateModal() {
    createError.hidden = true;
    createError.textContent = '';
    createName.value = '';
    openModal(createModal, createName);
  }

  function closeCreateModal() {
    createError.hidden = true;
    createError.textContent = '';
    closeModal(createModal);
  }

  // The same modal shell as the projects list: name field, inline error and
  // Create/Cancel actions. Validation stays on the server; the client only
  // refuses an empty name so the round trip is not wasted.
  async function createProject(e) {
    if (e) e.preventDefault();
    const name = createName.value.trim();
    if (!name) {
      createError.textContent = 'Enter a project name';
      createError.hidden = false;
      return;
    }
    try {
      await api('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      }, 'cannot create project');
      closeCreateModal();
      await loadProjects();
    } catch (err) {
      createError.textContent = err.message;
      createError.hidden = false;
    }
  }

  function openProjectsModal() {
    openModal(projectsModal, $('#projects-close'));
    loadProjects();
  }

  function closeProjectsModal() {
    projectsErrorShow('');
    closeModal(projectsModal);
  }

  function toggleProjectTab(projectName, checked) {
    // We need the full project info; fetch from server
    api('/api/projects', undefined, 'cannot list projects')
      .then((j) => {
        const project = j.projects.find((p) => p.name === projectName);
        if (!project) return;
        if (checked) {
          addProjectTab(project);
        } else {
          // Remove tab
          const idx = tabs.findIndex((t) => t.name === projectName);
          if (idx >= 0) doCloseTab(idx);
        }
        // The modal stays open after a checkbox click: the user picks
        // several projects one by one without reopening the window.
      })
      .catch((err) => projectsErrorShow(err.message));
  }

  // ---------- confirm modal ----------

  let confirmResolve = null;

  function showConfirm(message, okLabel) {
    return new Promise((resolve) => {
      confirmMessage.textContent = message;
      confirmOk.textContent = okLabel || 'OK';
      confirmResolve = resolve;
      openModal(confirmModal, confirmOk);
    });
  }

  function closeConfirm(result) {
    closeModal(confirmModal);
    if (confirmResolve) {
      confirmResolve(result);
      confirmResolve = null;
    }
  }

  confirmOk.addEventListener('click', () => closeConfirm(true));
  confirmCancel.addEventListener('click', () => closeConfirm(false));
  confirmModal.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeConfirm(false);
  });

  // ---------- project deletion ----------
  projectsList.addEventListener('click', (e) => {
    const del = e.target.closest('.delete-project');
    if (!del) return;
    e.preventDefault();
    e.stopPropagation();
    const name = del.dataset.project;
    showConfirm('Delete project "' + name + '"? The whole project folder and all its files will be permanently deleted.', 'Delete')
      .then((ok) => {
        if (!ok) return;
        api('/api/projects', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }, 'cannot delete project')
          .then(() => {
            const idx = tabs.findIndex((t) => t.name === name);
            if (idx >= 0) doCloseTab(idx);
            loadProjects();
            projectsErrorShow('');
          })
          .catch((err) => projectsErrorShow(err.message));
      });
  });

  // ---------- rendering ----------

  function clearSearchHighlight() {
    boardEl.querySelectorAll('.task.search-hit').forEach((el) => el.classList.remove('search-hit'));
    searchCountEl.textContent = '';
    searchCountEl.hidden = true;
  }

  function highlightSearchResults(query) {
    clearSearchHighlight();
    if (!query) return;
    const q = query.toLowerCase();
    let count = 0;
    boardEl.querySelectorAll('.task').forEach((task) => {
      const raw = (task.dataset.raw || '').toLowerCase();
      if (raw.includes(q)) {
        task.classList.add('search-hit');
        count++;
      }
    });
    searchCountEl.textContent = String(count);
    searchCountEl.hidden = false;
  }

  searchEl.addEventListener('input', () => highlightSearchResults(searchEl.value.trim()));
  searchClearEl.addEventListener('click', () => {
    searchEl.value = '';
    clearSearchHighlight();
    searchEl.focus();
  });

  function taskHtml(task, section) {
    const tags = tagsOf(task.text);
    const prio = tags.find((t) => PRIO_TAG.test(t));
    const cls = ['task'];
    if (prio) cls.push('prio-' + prio.slice(1));
    const showTags = tags.filter((t) => !/^@(?:created|edited):/i.test(t));
    const tagsHtml = showTags.length
      ? '<span class="tags">' + showTags.map((t) =>
          '<i class="tag ' + (PRIO_TAG.test(t) ? 'prio ' + t.slice(1) : 'agent') +
          '">' + esc(t) + '</i>').join('') + '</span>'
      : '';
    const metaHtml = tagsHtml ? '<div class="meta">' + tagsHtml + '</div>' : '';
    return '<div class="' + cls.join(' ') + '" draggable="true" data-section="' +
      esc(section) + '" data-index="' + task.index + '" data-raw="' + esc(task.text) + '">' +
      '<div class="body"><span class="text">' + esc(stripTags(task.text)) + '</span>' + metaHtml + '</div>' +
      '<div class="ctrls">' +
      '<button class="edit-btn" title="edit" aria-label="edit">✎</button>' +
      '<span class="handle" title="drag">⠿</span>' +
      '<button class="del" title="delete" aria-label="delete">×</button>' +
      '</div>' +
      '</div>';
  }

  // An open add/edit-task modal must not be wiped by an external update:
  // renders coming from SSE are queued and applied on close. The modal
  // lives outside #board, so a re-render never touches the typed text.
  function inputWindowOpen() {
    return !!document.querySelector('#task-modal:not([hidden])');
  }

  function flushPending() {
    if (pendingBoard && !inputWindowOpen()) render(pendingBoard);
  }

  function render(board) {
    pendingBoard = null;
    boardRev = board.rev || '';
    searchEl.value = '';
    clearSearchHighlight();
    // Only the sections the file actually has — no phantom canonical columns;
    // a board without any section (new project) starts with the canonical four
    // so the first task has somewhere to go.
    const names = board.sections.length
      ? [...new Set(board.sections.map((s) => s.name))]
      : CANONICAL.slice();
    boardEl.innerHTML = names.map((name) => {
      const sec = board.sections.find((s) => s.name === name) || { name, tasks: [] };
      const isDone = name.trim().toLowerCase() === 'done';
      const isInProgress = name.trim().toLowerCase() === 'in progress';
      const canAdd = !isDone && !isInProgress;
      return '<section class="col" data-section="' + esc(name) + '">' +
        '<h2><span class="h2-left">' + esc(name) +
        '<span class="count">' + sec.tasks.length + '</span></span>' +
        '<span class="h2-right">' +
        (canAdd
          ? '<button class="add-btn" data-section="' + esc(name) +
            '" title="Add task" aria-label="add task">+</button>'
          : '') +
        (isDone
          ? '<button class="clear-btn" data-section="' + esc(name) +
            '" title="Clear all completed tasks" aria-label="clear all completed">✕</button>'
          : '') +
        '<button class="sort-btn" data-section="' + esc(name) +
        '" title="Sort by priority" aria-label="sort by priority">⇅</button>' +
        '</span></h2>' +
        '<div class="list" data-section="' + esc(name) + '">' +
        sec.tasks.map((t) => taskHtml(t, name)).join('') + '</div>' +
        '</section>';
    }).join('');
    if (!board.exists) {
      notice('TODO.md not found in ' + board.folder + ' — add a task to create it.');
    } else if (!noticeEl.classList.contains('error')) {
      noticeEl.hidden = true;
    }
  }

  function connect() {
    if (es) es.close();
    es = new EventSource('/events?project=' + encodeURIComponent(projectName));
    es.onopen = () => connEl.classList.replace('off', 'on');
    es.onerror = () => connEl.classList.replace('on', 'off');
    es.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type !== 'board') return;
      // don't destroy what the user is typing: queue and apply on close
      if (inputWindowOpen()) pendingBoard = msg.board;
      else render(msg.board);
    };
  }

  // The "+" button in a column header opens this modal for that column;
  // the card goes to the section whose button was clicked.
  function openTaskModal(section) {
    editTarget = null;
    addSection = section;
    taskModalTitle.textContent = 'Add task';
    taskAddBtn.textContent = 'Add';
    taskDialog.setAttribute('aria-label', 'Add task');
    taskText.value = '';
    syncTaskChips();
    openModal(taskModal, taskText);
    fitTaskText();
  }

  // The pencil on a card opens the same shell in edit mode: the field holds
  // the card text, the submit button saves instead of adding.
  function openEditTaskModal(task) {
    editTarget = {
      section: task.dataset.section,
      index: Number(task.dataset.index),
      raw: task.dataset.raw,
    };
    taskModalTitle.textContent = 'Edit task';
    taskAddBtn.textContent = 'Save';
    taskDialog.setAttribute('aria-label', 'Edit task');
    taskText.value = stripSysTags(task.dataset.raw);
    syncTaskChips();
    openModal(taskModal, taskText);
    fitTaskText();
  }

  function closeTaskModal() {
    closeModal(taskModal);
    editTarget = null;
    flushPending(); // apply any update that arrived while typing
  }

  // The modal's Add button (and Enter in its field) commits the card to
  // the section whose "+" button opened the modal. In edit mode the same
  // button saves the card text back to its section and index. In edit mode
  // an empty or unchanged field just closes the modal without a request;
  // in add mode an empty field leaves the modal open.
  // The field is multiline: Shift+Enter inserts a line break while typing,
  // and any break collapses to a space on submit — a card is one TODO.md
  // line and the server rejects text containing a newline.
  function submitTask(e) {
    if (e) e.preventDefault();
    if (editTarget) {
      const text = stripSysTags(taskText.value.trim().replace(/[\r\n]+/g, ' '));
      if (!text || text === stripSysTags(editTarget.raw)) {
        closeTaskModal();
        return;
      }
      const { section, index } = editTarget;
      closeTaskModal();
      post({ action: 'edit', section, index, text }).catch(() => {});
      return;
    }
    const text = taskText.value.trim().replace(/[\r\n]+/g, ' ');
    if (!text) return;
    const section = addSection;
    closeTaskModal();
    post({ action: 'add', section, text }).catch(() => {});
  }

  $('#task-form').addEventListener('submit', submitTask);
  taskText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitTask();
    }
  });

  // The add-task field grows with its content: three rows when empty, up to
  // the height the window leaves for the dialog, then it scrolls.
  function fitTaskText() {
    if (taskModal.hidden) return;
    taskText.style.height = 'auto';
    const cs = getComputedStyle(taskText);
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const dialog = taskModal.querySelector('.dialog');
    const chrome = dialog.offsetHeight - taskText.offsetHeight;
    const max = Math.max(taskText.offsetHeight, window.innerHeight - 40 - chrome);
    const height = Math.min(taskText.scrollHeight + border, max);
    taskText.style.height = height + 'px';
    taskText.style.overflowY = taskText.scrollHeight + border > height ? 'auto' : 'hidden';
  }

  taskText.addEventListener('input', () => {
    fitTaskText();
    syncTaskChips();
  });
  window.addEventListener('resize', fitTaskText);

  // The chips under the field write the tags the server already parses: one
  // priority tag and the repeat tag @loop. The text stays the only source of
  // truth, so a tag typed by hand lights its chip too. Clicking an active
  // chip removes the tag; a priority chip replaces the previous one.
  const prioRe = /(^|[ \t])@(high|mid|medium|low)(?=[ \t]|$)/i;
  const loopRe = /(^|[ \t])@loop(?![\w-])/i;

  function currentPrio(text) {
    const m = text.match(prioRe);
    if (!m) return '';
    const kind = m[2].toLowerCase();
    return kind === 'medium' ? 'mid' : kind;
  }

  // Remove every match plus one adjacent separator, so the words around a
  // dropped tag keep a single space and the rest of the text stays untouched.
  function dropTag(text, re) {
    let out = text;
    for (;;) {
      const m = out.match(re);
      if (!m) return out.trim();
      const start = m.index + (m[1] ? 1 : 0);
      let end = m.index + m[0].length;
      if (out[end] === ' ' || out[end] === '\t') end++;
      out = out.slice(0, start) + out.slice(end);
    }
  }

  function withTag(text, tag) {
    const base = text.trim();
    return base ? base + ' ' + tag : tag;
  }

  function syncTaskChips() {
    const text = taskText.value;
    const prio = currentPrio(text);
    taskChips.querySelectorAll('.chip[data-prio]').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(chip.dataset.prio === prio));
    });
    taskChips.querySelector('.chip[data-loop]')
      .setAttribute('aria-pressed', String(loopRe.test(text)));
  }

  taskChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    let text = taskText.value.trim();
    if (chip.dataset.prio) {
      const kind = chip.dataset.prio;
      const active = currentPrio(text) === kind;
      text = dropTag(text, prioRe);
      if (!active) text = withTag(text, '@' + kind);
    } else if (chip.dataset.loop !== undefined) {
      const active = loopRe.test(text);
      text = dropTag(text, loopRe);
      if (!active) text = withTag(text, '@loop');
    } else {
      return;
    }
    taskText.value = text;
    syncTaskChips();
    fitTaskText();
    taskText.focus();
    taskText.setSelectionRange(text.length, text.length);
  });

  $('#task-cancel').addEventListener('click', closeTaskModal);

  // ---------- events ----------

  tabList.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (tab) activate(Number(tab.dataset.i));
  });

  // Tabs can be dragged along the strip to change their order. Order lives in
  // localStorage only: the file is untouched, so no request is sent.
  tabList.addEventListener('dragstart', (e) => {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    tabDragIdx = Number(tab.dataset.i);
    tab.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(tabDragIdx)); } catch {}
    }
  });

  tabList.addEventListener('dragover', (e) => {
    if (tabDragIdx === null) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    markTabSlot(tabSlotAt(e.clientX, e.clientY));
  });

  tabList.addEventListener('drop', (e) => {
    if (tabDragIdx === null) return;
    e.preventDefault();
    const from = tabDragIdx;
    let to = tabSlotAt(e.clientX, e.clientY);
    tabDragIdx = null;
    clearTabSlot();
    if (from < to) to--; // the dragged tab is gone before the insert
    if (to === from || to < 0) { renderTabs(); return; }
    tabs.splice(to, 0, tabs.splice(from, 1)[0]);
    saveTabs();
    renderTabs();
  });

  tabList.addEventListener('dragend', () => {
    tabDragIdx = null;
    clearTabSlot();
    // a drop outside the strip posts nothing: re-render to drop the dimming
    if (tabList.querySelector('.tab.dragging')) renderTabs();
  });

  // A card dragged onto a project tab switches to that project; the card is
  // then added there and removed from the source project (see crossMove).
  tabList.addEventListener('dragover', (e) => {
    if (!drag) return;
    const tab = e.target.closest('.tab');
    if (!tab) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    tab.classList.add('drag-over');
  });

  tabList.addEventListener('dragleave', (e) => {
    const tab = e.target.closest('.tab');
    if (tab) tab.classList.remove('drag-over');
  });

  tabList.addEventListener('drop', (e) => {
    if (!drag) return;
    const tab = e.target.closest('.tab');
    if (!tab) return;
    e.preventDefault();
    tab.classList.remove('drag-over');
    const idx = Number(tab.dataset.i);
    if (Number.isNaN(idx) || idx < 0 || idx >= tabs.length) return;
    if (tabs[idx].name === drag.sourceProject) return;
    crossMove = {
      sourceProject: drag.sourceProject,
      sourceSection: drag.section,
      sourceIndex: drag.index,
      text: drag.el.dataset.raw,
    };
    drag.el.classList.remove('dragging');
    drag = null;
    lastDragEnd = Date.now();
    activate(idx);
  });

  $('#add-tab').addEventListener('click', openProjectsModal);
  $('#settings-btn').addEventListener('click', openSettingsModal);

  // One click handler for the board: header buttons first ("+" opens the
  // add-task modal, "⇅" sorts the column by priority, "✕" on Done clears
  // every completed task — confirm first, it deletes lines), then card
  // controls (edit, delete, drag handle) and finally the priority cycle on
  // the card body itself.
  boardEl.addEventListener('click', (e) => {
    const sort = e.target.closest('.sort-btn');
    if (sort) {
      post({ action: 'sort', section: sort.dataset.section }).catch(() => {});
      return;
    }
    const clear = e.target.closest('.clear-btn');
    if (clear) {
      const n = clear.closest('.col').querySelectorAll('.task').length;
      if (n) {
        showConfirm('Clear all ' + n + ' completed tasks?', 'Clear')
          .then((ok) => {
            if (ok) {
              post({ action: 'clear', section: clear.dataset.section }).catch(() => {});
            }
          });
      }
      return;
    }
    const btn = e.target.closest('.add-btn');
    if (btn) {
      openTaskModal(btn.dataset.section);
      return;
    }
    if (e.target.id === 'empty-add') {
      openProjectsModal();
      return;
    }
    if (e.target.id === 'retry-load') {
      loadBoard(); // re-issue the load request for the same project
      return;
    }
    if (e.target.id === 'recreate-project') {
      // The folder is gone: recreate it with a canonical TODO.md, then load.
      api('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: failedLoad.project }),
      }, 'cannot create project')
        .then(() => loadBoard())
        .catch((err) => notice(err.message, true, true));
      return;
    }
    if (e.target.id === 'close-failed-tab') {
      const idx = tabs.findIndex((t) => t.name === failedLoad.project);
      if (idx >= 0) doCloseTab(idx);
      return;
    }
    if (Date.now() - lastDragEnd < 250) return;
    if (e.target.closest('.edit-btn')) {
      const t = e.target.closest('.task');
      if (t) openEditTaskModal(t);
      return;
    }
    if (e.target.closest('.del')) {
      const t = e.target.closest('.task');
      if (t && !cardMutationBlocked()) {
        lastMutationClick = Date.now();
        post({ action: 'delete', section: t.dataset.section, index: Number(t.dataset.index) })
          .catch(() => {});
      }
      return;
    }
    if (e.target.closest('.handle')) return;
    const task = e.target.closest('.task');
    if (!task || cardMutationBlocked()) return;
    lastMutationClick = Date.now();
    // click cycles the priority tag (none -> @low -> @mid -> @high -> none);
    // ordering of the column does not change on click
    post({ action: 'priority', section: task.dataset.section, index: Number(task.dataset.index) })
      .catch(() => {});
  });

  boardEl.addEventListener('dragstart', (e) => {
    const task = e.target.closest('.task');
    if (!task) return;
    drag = { section: task.dataset.section, index: Number(task.dataset.index), el: task, sourceProject: projectName };
    task.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', task.dataset.index);
  });

  // A thin line marks the slot the dragged card would land in, the same way
  // the tab strip marks a dragged tab. It lives inside the list, so the gap
  // is visible before the drop.
  let dropLine = null;

  function showDropLine(list, at) {
    if (!dropLine) {
      dropLine = document.createElement('div');
      dropLine.className = 'drop-line';
    }
    const tasks = [...list.querySelectorAll('.task')].filter((t) => t !== drag.el);
    if (tasks[at]) list.insertBefore(dropLine, tasks[at]);
    else list.appendChild(dropLine);
  }

  function hideDropLine() {
    if (dropLine && dropLine.parentNode) dropLine.parentNode.removeChild(dropLine);
  }

  boardEl.addEventListener('dragend', () => {
    if (drag) drag.el.classList.remove('dragging');
    document.querySelectorAll('.list.over').forEach((el) => el.classList.remove('over'));
    hideDropLine();
    drag = null;
    lastDragEnd = Date.now();
  });

  boardEl.addEventListener('dragover', (e) => {
    const list = e.target.closest('.list');
    if (!list || !drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    list.classList.add('over');
    showDropLine(list, dropIndex(list, e.clientY, drag.el));
  });

  boardEl.addEventListener('dragleave', (e) => {
    const list = e.target.closest('.list');
    if (list && !list.contains(e.relatedTarget)) {
      list.classList.remove('over');
      hideDropLine();
    }
  });

  boardEl.addEventListener('drop', (e) => {
    const list = e.target.closest('.list');
    if (!list || !drag) return;
    e.preventDefault();
    const section = list.dataset.section;
    const to = dropIndex(list, e.clientY, drag.el);
    document.querySelectorAll('.list.over').forEach((el) => el.classList.remove('over'));
    hideDropLine();
    if (!(section === drag.section && to === drag.index)) {
      post({
        action: 'move',
        from: { section: drag.section, index: drag.index },
        to: { section, index: to },
      }).catch(() => {});
    }
    // a same-spot drop posts nothing, so no re-render will come to undo
    // the dimming — clear it here, before dragend finds drag already null
    drag.el.classList.remove('dragging');
    drag = null;
  });

  // Insertion point among tasks of the list, excluding the dragged one
  // (i.e. the index after removal — matches server semantics).
  function dropIndex(list, y, dragged) {
    const tasks = [...list.querySelectorAll('.task')].filter((t) => t !== dragged);
    for (let i = 0; i < tasks.length; i++) {
      const r = tasks[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return tasks.length;
  }

  // projects modal: checkbox clicks
  projectsList.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-project]');
    if (!input) return;
    const name = input.dataset.project;
    toggleProjectTab(name, input.checked);
  });
  $('#projects-create').addEventListener('click', openCreateModal);
  $('#projects-close').addEventListener('click', closeProjectsModal);
  projectsModal.addEventListener('click', (e) => {
    if (e.target === projectsModal) closeProjectsModal();
  });
  createForm.addEventListener('submit', createProject);
  $('#create-cancel').addEventListener('click', closeCreateModal);
  createModal.addEventListener('click', (e) => {
    if (e.target === createModal) closeCreateModal();
  });

  // ---------- settings modal ----------

  function openSettingsModal() {
    openModal(settingsModal);
    loadSettings();
  }

  function closeSettingsModal() {
    closeModal(settingsModal);
  }

  async function loadSettings() {
    const body = $('#settings-body');
    body.innerHTML = '<p class="muted">Loading…</p>';
    try {
      const res = await api('/api/config', undefined, 'cannot load settings');
      settingsBootId = res.bootId || '';
      settingsView = {
        baseDir: res.baseDir,
        lanAccess: res.lanAccess === true,
        autoStart: res.autoStart === true,
        autoStartActive: res.autoStartActive === true,
        autoStartDetail: res.autoStartDetail || '',
        autoStartError: res.autoStartError || '',
        lanUrls: res.lanUrls || [],
        pin: res.pin || '0000',
        port: res.port,
        savedPort: res.savedPort || res.port,
        portFromEnv: res.portFromEnv === true,
        portLocked: res.portLocked === true,
        remote: res.remote === true,
        version: res.version || '',
      };
      renderSettingsTabs();
      switchSettingsTab('general');
    } catch (err) {
      body.innerHTML = '<p class="error">Failed to load: ' + esc(err.message) + '</p>';
    }
    renderSettingsFooter();
  }

  // Poll the config endpoint while the old process exits and the new one
  // starts. A new bootId means the replacement server is answering.
  async function probeConfig() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const r = await fetch('/api/config', { signal: controller.signal });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function currentPort() {
    const port = Number(location.port);
    if (port) return port;
    return location.protocol === 'https:' ? 443 : 80;
  }

  function portOrigin(port) {
    return location.protocol + '//' + location.hostname + ':' + port;
  }

  // The page cannot read the JSON of a server on another port (no CORS),
  // so a changed port is probed for reachability only: an opaque no-cors
  // response still resolves once the new server answers.
  async function probePort(port) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      await fetch(portOrigin(port) + '/api/config', {
        mode: 'no-cors', cache: 'no-store', signal: controller.signal,
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function waitForRestart(oldBootId, targetPort) {
    const deadline = Date.now() + 20000;
    const changed = Number(targetPort) !== currentPort();
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (changed) {
        if (await probePort(targetPort)) return true;
        continue;
      }
      const res = await probeConfig();
      if (res && res.bootId && res.bootId !== oldBootId) return true;
    }
    return false;
  }

  function showSettingsError(message) {
    const el = $('#settings-error');
    if (el) {
      el.textContent = message;
      el.hidden = false;
    } else {
      notice(message, true, true);
    }
  }

  // Read the settings of the open tab. Fields that are not in the DOM keep
  // their loaded values, so saving from one tab never resets another tab.
  function collectSettings() {
    const input = $('#base-dir');
    const dir = input ? input.value.trim() : (settingsView ? settingsView.baseDir : '');
    if (!dir) return { error: 'Directory path required' };
    const payload = { baseDir: dir };
    const lanInput = $('#lan-access');
    const pinInput = $('#pin-code');
    const portInput = $('#server-port');
    const autoStartInput = $('#auto-start');
    if (lanInput) payload.lanAccess = lanInput.checked;
    if (autoStartInput) payload.autoStart = autoStartInput.checked;
    if (pinInput && pinInput.value.trim()) payload.pin = pinInput.value.trim();
    let port = null;
    if (portInput && !portInput.disabled) {
      port = Number(portInput.value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { error: 'Port must be an integer from 1 to 65535' };
      }
      payload.port = port;
    }
    return { payload, port };
  }

  async function restartServer() {
    const btn = $('#settings-restart');
    if (!btn) return;
    const { payload, port, error } = collectSettings();
    if (error) {
      showSettingsError(error);
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Restarting…';
    const errorEl = $('#settings-error');
    if (errorEl) errorEl.hidden = true;
    const targetPort = port ||
      (settingsView && settingsView.savedPort ? Number(settingsView.savedPort) : currentPort());
    try {
      // Restart saves the open tab first: the new process reads config.json,
      // so a port typed right before the click is not lost.
      await api('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }, 'cannot save settings');
      // Ask the server to restart: it spawns a detached child and exits.
      // The old process exits ~50ms after sending the response, so the
      // fetch can fail with a network error — that is expected.
      try {
        await api('/api/restart', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }, 'cannot restart server');
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
      }
      notice('Server restarting…', false, true);
      if (await waitForRestart(settingsBootId, targetPort)) {
        if (targetPort !== currentPort()) {
          location.replace(portOrigin(targetPort) + location.pathname + location.search + location.hash);
        } else {
          location.reload();
        }
      } else {
        notice('Server did not come back after restart', true, true);
      }
    } catch (err) {
      showSettingsError(err.message);
      btn.disabled = false;
      btn.textContent = 'Restart server';
    }
  }

  function renderSettingsTabs() {
    const nav = $('#settings-nav');
    nav.innerHTML = SETTINGS_TABS.map((t) =>
      '<button type="button" id="settings-tab-' + t.id + '" class="settings-tab' +
      (t.id === settingsTab ? ' active' : '') +
      '" data-settings-tab="' + t.id + '" role="tab" aria-selected="' + (t.id === settingsTab) + '">' +
      esc(t.label) + '</button>'
    ).join('');
  }

  $('#settings-nav').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-settings-tab]');
    if (btn) switchSettingsTab(btn.dataset.settingsTab);
  });

  function switchSettingsTab(tab) {
    if (!SETTINGS_TABS.some((t) => t.id === tab)) return;
    settingsTab = tab;
    document.querySelectorAll('#settings-nav [data-settings-tab]').forEach((btn) => {
      const on = btn.dataset.settingsTab === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (tab === 'general') {
      if (settingsView) renderSettings(settingsView.baseDir, settingsView.lanAccess,
        settingsView.autoStart, settingsView.autoStartActive, settingsView.autoStartDetail,
        settingsView.autoStartError, settingsView.lanUrls, settingsView.pin, settingsView.remote);
    } else if (tab === 'theme') {
      renderSettingsTheme();
    } else if (tab === 'lan') {
      if (settingsView) renderSettingsLan(settingsView.lanAccess, settingsView.lanUrls, settingsView.pin);
    } else if (tab === 'system') {
      if (settingsView) renderSettingsSystem(settingsView.port, settingsView.savedPort, settingsView.portFromEnv, settingsView.portLocked);
    } else if (tab === 'about') {
      if (settingsView) renderAbout(settingsView.version);
    }
  }

  function renderSettingsTheme() {
    const body = $('#settings-body');
    body.innerHTML = `
      <h3>Theme</h3>
      <div class="setting-row">
        <label>Theme</label>
        <div class="theme-options">
          ${Object.keys(THEMES).map((id) => `
            <button type="button" class="theme-opt${id === themeId ? ' active' : ''}" data-theme="${id}">
              <span class="swatch" style="background: ${THEMES[id].vars['--bg']}"></span>
              ${THEMES[id].label}
            </button>`).join('')}
        </div>
        <p class="hint">Preview and apply instantly. The choice is saved in this browser.</p>
      </div>
      <div class="setting-row">
        <label>Project tabs</label>
        <div class="theme-options">
          <button type="button" class="theme-opt tabs-pos-opt${tabsPos === 'top' ? ' active' : ''}" data-tabs-pos="top" aria-pressed="${tabsPos === 'top'}">Top</button>
          <button type="button" class="theme-opt tabs-pos-opt${tabsPos === 'left' ? ' active' : ''}" data-tabs-pos="left" aria-pressed="${tabsPos === 'left'}">Left</button>
        </div>
        <p class="hint">Move the project tabs to a vertical rail on the left. Left rails have a collapsible width, dragged on the divider.</p>
      </div>
    `;
    body.querySelectorAll('.theme-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.tabsPos) {
          applyTabsPos(btn.dataset.tabsPos);
          renderSettingsTheme();
          return;
        }
        themeId = btn.dataset.theme;
        applyTheme(themeId);
        renderSettingsTheme();
      });
    });
  }

  function applyTheme(id) {
    const t = THEMES[id] || THEMES.dark;
    const root = document.documentElement;
    Object.keys(t.vars).forEach((k) => root.style.setProperty(k, t.vars[k]));
    try { localStorage.setItem('tb-theme', id); } catch {}
    themeId = id;
  }

  function applyTabsPos(pos) {
    tabsPos = pos === 'left' ? 'left' : 'top';
    document.body.classList.toggle('tabs-left', tabsPos === 'left');
    document.body.classList.toggle('tabs-collapsed', tabsCollapsed && tabsPos === 'left');
    try { localStorage.setItem('tb-tabs-position', tabsPos); } catch {}
  }

  function applyTabsCollapsed(collapsed) {
    tabsCollapsed = !!collapsed;
    document.body.classList.toggle('tabs-collapsed', tabsCollapsed && tabsPos === 'left');
    tabsToggleEl.textContent = tabsCollapsed ? '›' : '‹';
    tabsToggleEl.setAttribute('aria-expanded', String(!tabsCollapsed));
    const label = tabsCollapsed ? 'Expand project tabs' : 'Collapse project tabs';
    tabsToggleEl.title = label;
    tabsToggleEl.setAttribute('aria-label', label);
    try { localStorage.setItem('tb-tabs-collapsed', tabsCollapsed ? '1' : '0'); } catch {}
  }

  tabsToggleEl.addEventListener('click', () => applyTabsCollapsed(!tabsCollapsed));

  function applyTabsWidth(width) {
    tabsWidth = Math.min(TABS_WIDTH_MAX, Math.max(TABS_WIDTH_MIN, width));
    document.documentElement.style.setProperty('--tabs-width', tabsWidth + 'px');
  }

  tabsResizeEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    document.body.classList.add('tabs-resizing');
    tabsResizeEl.setPointerCapture(e.pointerId);
    let live = tabsWidth;
    const clamp = (v) => Math.min(TABS_WIDTH_MAX, Math.max(TABS_WIDTH_MIN, Math.round(v)));
    const move = (ev) => {
      live = clamp(ev.clientX);
      applyTabsWidth(live);
    };
    const up = (ev) => {
      document.body.classList.remove('tabs-resizing');
      tabsResizeEl.releasePointerCapture(ev.pointerId);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      tabsWidth = live;
      try { localStorage.setItem('tb-tabs-width', String(tabsWidth)); } catch {}
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  function renderSettingsSystem(port, savedPort, portFromEnv, portLocked) {
    const remote = settingsView && settingsView.remote === true;
    const body = $('#settings-body');
    const pending = Number(savedPort) !== Number(port);
    let portHint = 'The restart button saves this port and restarts the server.';
    if (portFromEnv) {
      portHint = 'The PORT environment variable overrides this setting.';
    } else if (portLocked) {
      portHint = 'The --port command-line flag locks this setting.';
    } else if (pending) {
      portHint = `Running on port ${esc(port)}. The restart button switches the server to ${esc(savedPort)}.`;
    }
    body.innerHTML = `
      <h3>System</h3>
      <div class="setting-row">
        <label>Server status</label>
        <div class="setting-inline">
          <span class="chip done">running</span>
        </div>
        ${remote ? '' : '<p class="hint">Use the button below to restart the server.</p>'}
      </div>
      ${remote ? '' : `
      <div class="setting-row">
        <label for="server-port">Server port</label>
        <div class="path-input-row">
          <input id="server-port" class="port-input" type="number" min="1" max="65535" step="1"
                 value="${esc(savedPort)}" spellcheck="false" autocomplete="off" ${portLocked ? 'disabled' : ''}>
        </div>
        <p class="hint" id="port-hint">${portHint}</p>
      </div>
      <div class="setting-row">
        <label>Restart</label>
        <button id="settings-restart" type="button">Restart server</button>
        <p class="hint">The page will reload automatically once the server comes back.</p>
      </div>
      <div class="setting-row">
        <label>Logs</label>
        <button id="settings-clear-logs" type="button">Clear log files</button>
        <p class="hint">Deletes saved log files. The current log file stays open and keeps recording.</p>
      </div>
      <div id="settings-error" role="alert" aria-live="assertive" hidden></div>
      `}
    `;
    const portInput = $('#server-port');
    const portHintEl = $('#port-hint');
    if (portInput && !portInput.disabled && portHintEl) {
      portInput.addEventListener('input', () => {
        const value = Number(portInput.value);
        if (Number.isInteger(value) && value >= 1 && value <= 65535 && value !== Number(port)) {
          portHintEl.textContent = `The restart will switch the server from port ${port} to ${value}.`;
        } else {
          portHintEl.textContent = 'The restart button saves this port and restarts the server.';
        }
      });
    }
    const restartBtn = $('#settings-restart');
    if (restartBtn) restartBtn.addEventListener('click', restartServer);
    const clearLogsBtn = $('#settings-clear-logs');
    if (clearLogsBtn) clearLogsBtn.addEventListener('click', async () => {
      clearLogsBtn.disabled = true;
      try {
        const res = await api('/api/logs/clear', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }, 'cannot clear logs');
        notice(`Deleted ${res.deleted} log file${res.deleted === 1 ? '' : 's'}`, false);
      } catch (err) {
        showSettingsError(err.message);
      } finally {
        clearLogsBtn.disabled = false;
      }
    });
  }

  function compareVersions(a, b) {
    const parse = (v) => {
      const clean = String(v).replace(/^v/i, '').trim();
      const parts = clean.split('.').map((p) => {
        const n = Number(p);
        return Number.isInteger(n) ? n : 0;
      });
      while (parts.length < 3) parts.push(0);
      return parts;
    };
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) {
      if (pa[i] < pb[i]) return -1;
      if (pa[i] > pb[i]) return 1;
    }
    return 0;
  }

  function renderAbout(currentVersion) {
    const body = $('#settings-body');
    body.innerHTML = `
      <h3>About</h3>
      <div class="setting-row">
        <label>Version</label>
        <div class="setting-inline">
          <span class="chip done">Task Board v${esc(currentVersion)}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>Repository</label>
        <div class="setting-inline">
          <a id="about-repo-link" href="https://github.com/Rocaccel/agent-task-board" target="_blank" rel="noopener">github.com/Rocaccel/agent-task-board</a>
        </div>
      </div>
      <div class="setting-row">
        <label>Update</label>
        <button id="about-update-btn" type="button">Update</button>
        <p id="about-update-status" class="hint"></p>
      </div>
      <div class="setting-row">
        <label>Check for updates</label>
        <button id="about-check-updates" type="button">Check for updates</button>
        <p id="about-check-status" class="hint"></p>
      </div>
    `;
    const updateBtn = $('#about-update-btn');
    const statusEl = $('#about-update-status');
    if (updateBtn) {
      updateBtn.addEventListener('click', async () => {
        updateBtn.disabled = true;
        updateBtn.textContent = 'Checking...';
        statusEl.textContent = '';
        try {
          const result = await api('/api/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          }, 'cannot check for updates');
          if (result.status === 'updated') {
            statusEl.textContent = result.message;
            notice(result.message, false, true);
          } else if (result.status === 'up-to-date') {
            statusEl.textContent = result.message;
            notice(result.message, false, true);
          } else {
            statusEl.textContent = result.message || 'Update check failed';
            notice(result.message || 'Update check failed', true, true);
          }
        } catch (err) {
          statusEl.textContent = err.message || 'Update check failed';
          notice(err.message || 'Update check failed', true, true);
        } finally {
          updateBtn.disabled = false;
          updateBtn.textContent = 'Update';
        }
      });
    }

    const checkBtn = $('#about-check-updates');
    const checkStatusEl = $('#about-check-status');
    if (checkBtn) {
      checkBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        checkBtn.textContent = 'Checking...';
        checkStatusEl.textContent = '';
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
          const res = await fetch('https://api.github.com/repos/Rocaccel/agent-task-board/releases/latest', {
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (!res.ok) throw new Error(`GitHub API: ${res.status}`);
          const data = await res.json();
          const latestTag = data.tag_name || '';
          const cmp = compareVersions(currentVersion, latestTag);
          if (cmp < 0) {
            checkStatusEl.innerHTML = `New version <a href="${data.html_url || 'https://github.com/Rocaccel/agent-task-board/releases'}" target="_blank" rel="noopener">${esc(latestTag)}</a> available.`;
          } else {
            checkStatusEl.textContent = 'You have the latest version.';
          }
        } catch (err) {
          checkStatusEl.textContent = 'Could not check for updates: ' + (err.message || 'network error');
        } finally {
          checkBtn.disabled = false;
          checkBtn.textContent = 'Check for updates';
        }
      });
    }
  }

  function autoStartState(autoStart, active, detail, error) {
    if (error) return 'Autostart entry error: ' + error;
    if (autoStart && !active) return 'Not registered in the system. Save to apply.';
    if (!autoStart && active) return 'Still registered in the system. Save to remove it.';
    if (active) return 'Registered: ' + detail;
    return 'Not registered in the system.';
  }

  function renderSettings(baseDir, lanAccess, autoStart, autoStartActive,
                         autoStartDetail, autoStartError, lanUrls, pin, remote) {
    const body = $('#settings-body');
    if (remote) {
      body.innerHTML = `
        <p class="hint">Server settings are available only on the local machine.</p>
      `;
      return;
    }
    body.innerHTML = `
      <h3>General</h3>
      <div class="setting-row">
        <label for="base-dir">Projects directory</label>
        <div class="path-input-row">
          <input id="base-dir" type="text" value="${esc(baseDir)}" spellcheck="false" autocomplete="off">
          <button id="browse-dir" type="button" class="ghost" title="Choose folder">📁</button>
        </div>
        <p class="hint">Changes require server restart to take effect. Environment variable <code>TODO_BASE_DIR</code> overrides this setting.</p>
      </div>
      <div class="setting-row">
        <label for="auto-start">Autostart at system startup</label>
        <input id="auto-start" type="checkbox" ${autoStart ? 'checked' : ''}>
        <p class="hint">When enabled, Task Board starts automatically when you log in, without showing a console window. The change applies immediately.</p>
        <p class="hint${autoStartError ? ' error' : ''}" id="autostart-state">${esc(autoStartState(autoStart, autoStartActive, autoStartDetail, autoStartError))}</p>
      </div>
      <div class="setting-row">
        <label>Desktop shortcut</label>
        <button id="settings-desktop-shortcut" type="button" class="ghost">Add to desktop</button>
        <p class="hint">Creates a shortcut on the desktop with the current board address. The shortcut opens this board in the default browser as an application window.</p>
      </div>
      <div id="settings-error" role="alert" aria-live="assertive" hidden></div>
    `;
    const input = $('#base-dir');
    const browseBtn = $('#browse-dir');

    browseBtn.addEventListener('click', async () => {
      browseBtn.disabled = true;
      try {
        const res = await fetch('/api/pick-folder');
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'folder picker failed');
        }
        if (data.path) {
          input.value = data.path;
          input.focus();
        }
      } catch (err) {
        showSettingsError(err.message);
      } finally {
        browseBtn.disabled = false;
      }
    });

    const shortcutBtn = $('#settings-desktop-shortcut');
    shortcutBtn.addEventListener('click', async () => {
      shortcutBtn.disabled = true;
      try {
        const res = await api('/api/desktop-shortcut', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }, 'cannot create desktop shortcut');
        notice('Desktop shortcut created: ' + res.path, false);
      } catch (err) {
        showSettingsError(err.message);
      } finally {
        shortcutBtn.disabled = false;
      }
    });
  }

  function renderSettingsLan(lanAccess, lanUrls, pin) {
    const body = $('#settings-body');
    const remote = settingsView && settingsView.remote === true;
    if (remote) {
      body.innerHTML = `
        <p class="hint">Server settings are available only on the local machine.</p>
      `;
      return;
    }
    const urls = lanUrls.length
      ? lanUrls.map((u) => `<code>${esc(u)}</code>`).join(' ')
      : '<span class="muted">no network address found</span>';
    const addressesHint = lanAccess
      ? 'Open from another device:'
      : 'After enabling, open from another device:';
    const pinDisabled = lanAccess ? '' : 'disabled';
    body.innerHTML = `
      <h3>Lan</h3>
      <div class="setting-row">
        <label class="check-row" for="lan-access">
          <input id="lan-access" type="checkbox" ${lanAccess ? 'checked' : ''}>
          <span>Allow access from the local network</span>
        </label>
        <p class="hint">Restart the server to apply a change to this setting.</p>
        <p class="hint">${addressesHint} ${urls}</p>
      </div>
      <div class="setting-row">
        <label for="pin-code">PIN code</label>
        <div class="path-input-row">
          <input id="pin-code" type="password" inputmode="numeric" maxlength="4"
                 value="${esc(pin)}" spellcheck="false" autocomplete="off" ${pinDisabled}>
          <button id="pin-reveal" type="button" class="ghost" title="Show PIN"
                  aria-label="Show PIN" aria-pressed="false" ${pinDisabled}>👁</button>
        </div>
        <p class="hint">4 digits. <code>0000</code> turns protection off. Other devices must enter this PIN. Applies at once.</p>
        <p class="hint">The PIN can be changed only while LAN access is enabled.</p>
      </div>
    `;
    const lanInput = $('#lan-access');
    const pinInput = $('#pin-code');
    const pinReveal = $('#pin-reveal');

    lanInput.addEventListener('click', () => {
      const on = lanInput.checked;
      pinInput.disabled = !on;
      pinReveal.disabled = !on;
    });

    pinReveal.addEventListener('click', () => {
      if (pinInput.disabled) return;
      const visible = pinInput.type === 'text';
      pinInput.type = visible ? 'password' : 'text';
      pinReveal.textContent = visible ? '👁' : '🙈';
      pinReveal.setAttribute('aria-pressed', visible);
    });
  }

  // Persistent action buttons shown on every settings tab, detached from
  // #settings-body so they stay visible when the user switches tabs.
  function renderSettingsFooter() {
    const footer = $('#settings-footer');
    const remote = settingsView && settingsView.remote === true;
    footer.innerHTML = `
      <div class="settings-footer-version">Task Board v${settingsView ? settingsView.version : ''}</div>
      <div class="settings-footer-actions">
        ${!remote ? '<button id="settings-save" type="button">Save</button>' : ''}
        <button id="settings-cancel" type="button" class="ghost">Cancel</button>
      </div>
    `;
    const saveBtn = $('#settings-save');
    const cancelBtn = $('#settings-cancel');

    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const { payload, error } = collectSettings();
        if (error) {
          showSettingsError(error);
          return;
        }
        saveBtn.disabled = true;
        const errorEl = $('#settings-error');
        if (errorEl) errorEl.hidden = true;
        try {
          const saved = await api('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }, 'cannot save settings');
          if (saved && saved.restartRequired) {
            notice('Settings saved. Restart the server for changes to take effect.', false, true);
          } else {
            notice('Settings saved.', false, true);
          }
          closeSettingsModal();
        } catch (err) {
          const el = $('#settings-error');
          if (el) { el.textContent = err.message; el.hidden = false; }
        } finally {
          saveBtn.disabled = false;
        }
      });
    }
    if (cancelBtn) cancelBtn.addEventListener('click', closeSettingsModal);
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !modalStack.length) return;
    const top = modalStack[modalStack.length - 1].modal;
    if (top === confirmModal) closeConfirm(false);
    else if (top === createModal) closeCreateModal();
    else if (top === projectsModal) closeProjectsModal();
    else if (top === settingsModal) closeSettingsModal();
    else if (top === taskModal) closeTaskModal();
  });

  // ---------- init ----------

  // Restore the theme picked in the settings dialog, if any.
  try { themeId = localStorage.getItem('tb-theme') || 'dark'; } catch {}
  applyTheme(themeId);

  // Restore the project tabs position picked in the settings dialog, if any.
  try { tabsPos = localStorage.getItem('tb-tabs-position') || 'top'; } catch {}
  try { tabsCollapsed = localStorage.getItem('tb-tabs-collapsed') === '1'; } catch {}
  try { tabsWidth = Number(localStorage.getItem('tb-tabs-width')) || TABS_WIDTH_DEFAULT; } catch {}
  applyTabsWidth(tabsWidth);
  applyTabsPos(tabsPos);
  applyTabsCollapsed(tabsCollapsed);

  let saved = [];
  try { saved = JSON.parse(localStorage.getItem('tb-tabs') || '[]'); } catch {}
  // purge the pre-tabs key: it used to resurrect a closed tab after F5
  localStorage.removeItem('tb-folder');
  const urlProjectRaw = new URLSearchParams(location.search).get('project');
  const urlProject = urlProjectRaw && PROJECT_NAME_RE.test(urlProjectRaw) ? urlProjectRaw : '';
  if (urlProjectRaw && !urlProject) {
    const u = new URL(location.href);
    u.searchParams.delete('project');
    history.replaceState(null, '', u);
  }
  // A reload must not re-seed a tab from a stale ?project= left in the URL —
  // another board tab's F5 used to resurrect a project the user closed.
  // Fresh navigation (typed URL, agent link, bookmark) still opens it.
  const nav = performance.getEntriesByType('navigation')[0];
  const isReload = !!nav && nav.type === 'reload';
  if (urlProject && !isReload && !saved.some((t) => t.name === urlProject)) {
    // We don't know the path yet; will fetch from server after init
    saved.unshift({ name: urlProject, path: '' });
  }
  // Migrate old string tabs to objects and turn legacy path names into
  // folder names. Drop duplicates and names that can never load.
  const seenTabNames = new Set();
  tabs = saved.map((t) => (typeof t === 'string' ? { name: t, path: '' } : t))
    .map((t) => (t && typeof t.name === 'string'
      ? { ...t, name: normalizeTabName(t.name) }
      : null))
    .filter((t) => {
      if (!t || !t.name || seenTabNames.has(t.name)) return false;
      seenTabNames.add(t.name);
      return true;
    });
  saveTabs();

  if (!tabs.length) {
    // no projects: drop a stale project param so the next reload starts clean
    const u = new URL(location.href);
    if (u.searchParams.has('project')) {
      u.searchParams.delete('project');
      history.replaceState(null, '', u);
    }
    renderTabs();
    renderEmpty();
  } else {
    // The URL is the single source of the active project: a bare address
    // (no ?project=) opens the first tab.
    const idx = urlProject && tabs.some((t) => t.name === urlProject)
      ? tabs.findIndex((t) => t.name === urlProject)
      : 0;
    activate(idx);
  }
  // tb-active is retired: the active project lives in ?project= only.
  localStorage.removeItem('tb-active');
})();
