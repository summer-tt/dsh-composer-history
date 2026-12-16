// @vitest-environment jsdom
/**
 * CP-7 wiring regression: the plugin's history channel is the ui-conversation
 * Chat target, whose snapshot only exists after activation. The real assembler
 * activates a target synchronously inside the first `subscribe`, so these
 * cases prove the wiring subscribes before its first read on both install
 * paths — a cold first install (Session already current) and a late mount
 * (Session arrives through the sessions-list subscription) — and that recall
 * and persistence therefore see real nodes instead of the `undefined → []`
 * that silently emptied them before the fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as notices from '../src/client/compaction-notice.ts'
import { apply } from '../src/client/index.ts'
import { setComposerCaret } from '../src/client/composer-dom.ts'
import { STORE_KEY, loadEntries } from '../src/client/history-store.ts'
import { loadUsage } from '../src/client/insights.ts'
import { loadSnippets } from '../src/client/snippets.ts'
import type { ConversationNode } from '../src/client/node-views.ts'

const N = (node: object): ConversationNode => node as unknown as ConversationNode
const hello = N({ kind: 'user', seq: 1, content: [{ type: 'text', text: 'hello' }] })
const checkpoint = N({ kind: 'compaction', seq: 2, summary: 'earlier turns summarized' })

/** Real host composer shape: [data-input-scroll] > contenteditable div[data-composer-input]. */
function composerElement(): HTMLElement {
  const scroll = document.createElement('div')
  scroll.setAttribute('data-input-scroll', '')
  const composer = document.createElement('div')
  composer.setAttribute('data-composer-input', '')
  composer.setAttribute('contenteditable', 'true')
  scroll.appendChild(composer)
  document.body.appendChild(scroll)
  return composer
}

/**
 * Observable Chat target double: `getSnapshot()` is undefined until the first
 * subscribe, exactly like the host's BoundConversation before activation.
 */
function chatTarget(nodes: readonly ConversationNode[]) {
  const snapshotOf = (messages: readonly ConversationNode[]) => ({
    legacy: { nodes: messages },
    // Real 0.2.1-rc.2 targets also publish renderer nodes without content.
    nodes: { values: () => messages.map(node => ({ kind: node.kind, data: node })) },
  })
  let snapshot: ReturnType<typeof snapshotOf> | undefined
  type ChangeKind = 'replace' | 'append' | 'prepend'
  const entriesOf = (items: readonly ConversationNode[]) => items.map(({ seq, kind }) => ({
    event: { seq, type: kind === 'steering' ? 'user/steering' : 'user/message' },
  }))
  const changeOf = (kind: ChangeKind, items: readonly ConversationNode[]) => ({ kind, entries: entriesOf(items) })
  let current = nodes
  let window = { revision: 0, change: changeOf('replace', nodes) }
  const listeners = new Set<() => void>()
  return {
    source: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener)
        if (snapshot === undefined) {
          snapshot = snapshotOf(current)
          listener()
        }
        return () => { listeners.delete(listener) }
      },
    },
    eventSource: { getSnapshot: () => window },
    activated: () => snapshot !== undefined,
    subscriberCount: () => listeners.size,
    publish: (kind: ChangeKind, delta: readonly ConversationNode[]) => {
      if (kind === 'replace') current = delta
      else if (kind === 'prepend') current = [...delta, ...current]
      else current = [...current, ...delta]
      window = { revision: window.revision + 1, change: changeOf(kind, delta) }
      // The assembler reads the updated event window and publishes Chat before other feed listeners run.
      if (snapshot !== undefined) {
        snapshot = snapshotOf(current)
        for (const listener of listeners) listener()
      }
    },
  }
}

function mainSession() {
  return { ids: ['s1'], byId: { s1: { title: 't', blank: false, retainedBy: { mainView: 1 } } } }
}

/** Sessions-list double: a mutable snapshot plus manual notification. */
function sessionsList(initial: {
  current?: string | undefined
  ids: readonly string[]
  byId?: Record<string, { title?: string; blank?: boolean; retainedBy?: { mainView?: number } }> | undefined
}) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    list: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    set: (next: typeof initial) => {
      snapshot = next
      for (const listener of listeners) listener()
    },
    subscriberCount: () => listeners.size,
  }
}

/** Minimal client ctx over the doubles; returns the effect disposer and the setDraft spy. */
function harness(list: ReturnType<typeof sessionsList>, chats: Record<string, ReturnType<typeof chatTarget>>) {
  const actx = {}
  const draft = { text: '' }
  const setDraft = vi.fn((text: string) => { draft.text = text })
  let dispose: (() => void) | undefined
  const scope = {
    getSnapshot: () => ({ status: 'unavailable', value: undefined, writable: false, mode: 'memory' }),
    subscribe: (): (() => void) => () => {},
    set: (): Promise<void> => Promise.resolve(),
    unset: (): Promise<void> => Promise.resolve(),
  }
  const ctx = {
    effect: (fn: () => unknown): (() => void) => {
      dispose = fn() as (() => void) | undefined
      return () => dispose?.()
    },
    get: (name: string): unknown => {
      if (name === 'sessions') {
        return { list: list.list, scope: () => actx, binding: (id: string) => ({ eventSource: chats[id]!.eventSource }) }
      }
      if (name === 'uiConversation') {
        return { binding: (id: string) => ({ target: () => chats[id]!.source }) }
      }
      return undefined
    },
    configForms: { get: () => scope },
    conversation: {
      input: {
        for: () => ({
          state: { getSnapshot: () => ({ draft: draft.text, phase: 'plain' }) },
          setDraft,
        }),
      },
    },
  }
  return { ctx, setDraft, dispose: () => dispose?.() }
}

/** Dispatch one ArrowUp at the composer's first line and report the takeover. */
function pressArrowUp(composer: HTMLElement): KeyboardEvent {
  setComposerCaret(composer, 0)
  const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
  composer.dispatchEvent(event)
  return event
}

describe('Chat-target history wiring (CP-7)', () => {
  beforeEach(() => { localStorage.clear() })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    localStorage.clear()
  })

  it('serializes writes without attributing a queued prompt or snippet to the next session', () => {
    const pending: (() => void)[] = []
    const request = (name: string, _options: LockOptions, run: () => void) => {
      expect(name).toBe(STORE_KEY)
      pending.push(run)
      return Promise.resolve()
    }
    vi.stubGlobal('navigator', { locks: { request } })
    const list = sessionsList(mainSession())
    const h = harness(list, { s1: chatTarget([hello]), s2: chatTarget([]) })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { enableInsights: true, enableSnippets: true })
      const composer = composerElement()
      h.setDraft('/save review\nverify code')
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      composer.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(loadEntries(localStorage, STORE_KEY)).toEqual([])
      expect(loadSnippets(localStorage)).toEqual([])
      h.setDraft('new edit')
      list.set({ ids: ['s2'], byId: { s2: { title: 'next', retainedBy: { mainView: 1 } } } })
      for (const run of pending) run()
      expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])
      expect(loadUsage(localStorage)).toMatchObject([{ text: 'hello', sessions: ['s1'] }])
      expect(loadSnippets(localStorage)).toMatchObject([{ text: 'verify code', scope: 't' }])
      expect(h.setDraft).toHaveBeenLastCalledWith('new edit')
    } finally {
      vi.unstubAllGlobals()
      h.dispose()
    }
  })

  it('keeps accepted writes across settings refresh without updating the retired UI', () => {
    const pending: (() => void)[] = []
    vi.stubGlobal('navigator', { locks: { request: (_key: string, _options: LockOptions, run: () => void) => {
      pending.push(run)
      return Promise.resolve()
    } } })
    const list = sessionsList(mainSession())
    const h = harness(list, { s1: chatTarget([hello]), s2: chatTarget([]) })
    let refresh: (() => void) | undefined
    Object.assign(h.ctx.configForms.get(), { subscribe: (listen: () => void) => { refresh = listen; return () => {} } })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { enableSnippets: true })
      const oldNotice = document.querySelector('.__dsh-composer-history-notice__')!
      const composer = composerElement()
      h.setDraft('/save review\nverify code')
      composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      setComposerCaret(composer, 0)
      vi.spyOn(window, 'prompt').mockReturnValue(JSON.stringify({ schemaVersion: 1,
        data: { history: ['backup'], snippets: [], templates: [], insights: [] } }))
      composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true }))
      const paste = Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Paste JSON')
      expect(paste).toBeDefined()
      paste!.click()
      expect(pending).toHaveLength(4) // initial scrub, prompt, snippet and backup
      list.set({ ids: ['s2'], byId: { s2: { title: 'next', retainedBy: { mainView: 1 } } } })
      refresh!()
      expect(oldNotice.isConnected).toBe(false)
      for (const run of pending) run()
      expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello', 'backup'])
      expect(loadSnippets(localStorage)).toMatchObject([{ text: 'verify code', scope: 't' }])
      expect(oldNotice.textContent).toBe('')
      expect(h.setDraft).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      h.dispose()
    }
  })

  it('falls back when Web Locks is denied, without replaying writes after disposal', async () => {
    const request = vi.fn().mockRejectedValue(new DOMException('denied', 'SecurityError'))
    vi.stubGlobal('navigator', { locks: { request } })
    const chat = chatTarget([hello])
    const h = harness(sessionsList(mainSession()), { s1: chat })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0])
      await Promise.resolve()
      expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])
      chat.publish('append', [N({ kind: 'user', seq: 2, content: [{ type: 'text', text: 'late' }] })])
      expect(request).toHaveBeenCalledTimes(3) // initial scrub and two appends
      h.dispose()
      await Promise.resolve()
      expect(request.mock.calls[2]![1].signal.aborted).toBe(true)
      expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])
    } finally {
      vi.unstubAllGlobals()
      h.dispose()
    }
  })

  it('keeps live recall available when browser policy blocks localStorage itself', () => {
    const h = harness(sessionsList(mainSession()), { s1: chatTarget([hello]) })
    const denied = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('denied') })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0])
      expect(pressArrowUp(composerElement()).defaultPrevented).toBe(true)
      expect(h.setDraft).toHaveBeenCalledWith('hello')
    } finally {
      denied.mockRestore()
      h.dispose()
    }
  })

  it('cold install: subscribes (activating the target) before the first read', () => {
    const list = sessionsList(mainSession())
    const chat = chatTarget([hello])
    const h = harness(list, { s1: chat })

    // Before the fix this path threw TypeError (nodes undefined) or read [].
    expect(() => { apply(h.ctx as unknown as Parameters<typeof apply>[0]) }).not.toThrow()
    expect(chat.activated()).toBe(true)

    // The reconcile read real nodes: the user message reached the persisted store.
    expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])

    const composer = composerElement()
    const event = pressArrowUp(composer)
    expect(event.defaultPrevented).toBe(true)
    expect(h.setDraft).toHaveBeenCalledWith('hello')
    h.dispose()
  })

  it('boots with field references and recalls raw messages from a dual-shape Chat target', () => {
    const list = sessionsList(mainSession())
    const chat = chatTarget([hello])
    const h = harness(list, { s1: chat })
    const bootConfig = { recallWithDraft: { get: () => 'save' }, maxHistory: { get: () => 500 } }
    expect(() => apply(h.ctx as unknown as Parameters<typeof apply>[0],
      bootConfig as unknown as Parameters<typeof apply>[1])).not.toThrow()
    expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])
    expect(pressArrowUp(composerElement()).defaultPrevented).toBe(true)
    expect(h.setDraft).toHaveBeenCalledWith('hello')
    h.dispose()
  })

  it('late mount: re-targets when the current Session arrives after install', () => {
    const list = sessionsList({ ids: [], byId: {} })
    const chat = chatTarget([hello])
    const h = harness(list, { s1: chat })
    apply(h.ctx as unknown as Parameters<typeof apply>[0])
    expect(chat.activated()).toBe(false)

    // The sessions list publishes the current Session: the list subscription
    // must reconcile against the newly addressable Chat target.
    list.set(mainSession())
    expect(chat.activated()).toBe(true)
    expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])

    const composer = composerElement()
    expect(pressArrowUp(composer).defaultPrevented).toBe(true)
    expect(h.setDraft).toHaveBeenCalledWith('hello')
    h.dispose()
  })

  it('ignores a stale current field when another session owns the main view', () => {
    const list = sessionsList({
      current: 's1',
      ids: ['s1', 's2'],
      byId: { s1: { title: 'other', blank: false }, s2: { title: 'main', blank: false, retainedBy: { mainView: 1 } } },
    })
    const chat = chatTarget([hello])
    const h = harness(list, { s1: chatTarget([]), s2: chat })
    apply(h.ctx as unknown as Parameters<typeof apply>[0])
    expect(chat.activated()).toBe(true)

    const composer = composerElement()
    expect(pressArrowUp(composer).defaultPrevented).toBe(true)
    expect(h.setDraft).toHaveBeenCalledWith('hello')
    h.dispose()
  })

  it.each([undefined, false, true])('only shows a live compaction notice when configured (%s)', (showCompactionNotice) => {
    const list = sessionsList(mainSession())
    const chat = chatTarget([hello])
    const h = harness(list, { s1: chat })
    const config = showCompactionNotice === undefined ? {} : { showCompactionNotice }
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], config)
      expect(document.body.textContent).not.toContain('earlier turns summarized')
      chat.publish('append', [checkpoint])
      expect(document.body.textContent?.includes('earlier turns summarized')).toBe(showCompactionNotice === true)
    } finally { h.dispose() }
  })

  it('keeps a checkpoint from synchronous Chat activation silent', () => {
    const list = sessionsList(mainSession())
    const h = harness(list, { s1: chatTarget([hello, checkpoint]) })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { showCompactionNotice: true })
      expect(document.body.textContent).not.toContain('earlier turns summarized')
    } finally { h.dispose() }
  })

  it.each(['replace', 'prepend'] as const)('keeps a history %s silent after an empty checkpoint baseline', (kind) => {
    const list = sessionsList(mainSession())
    const recent = N({ kind: 'user', seq: 9, content: [{ type: 'text', text: 'recent' }] })
    const chat = chatTarget(kind === 'replace' ? [] : [recent])
    const h = harness(list, { s1: chat })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { showCompactionNotice: true })
      chat.publish(kind, [hello, checkpoint])
      expect(document.body.textContent).not.toContain('earlier turns summarized')
      expect(loadEntries(localStorage, STORE_KEY)).toContain('hello')
      chat.publish('append', [N({ kind: 'user', seq: 10, content: [{ type: 'text', text: 'next' }] })])
      expect(document.body.textContent).not.toContain('earlier turns summarized')
    } finally { h.dispose() }
  })

  it('announces one active append across repeated list updates and keeps inactive appends silent on return', () => {
    // show() refreshes the same DOM element, so counting visible elements would miss duplicate calls.
    const createNotice = notices.createCompactionNotice
    const shown = vi.fn()
    vi.spyOn(notices, 'createCompactionNotice').mockImplementation(deps => {
      const notice = createNotice(deps)!
      return { ...notice, show(info) { shown(info.seq); notice.show(info) } }
    })
    const session = (id: string) => ({ ids: ['s1', 's2'], byId: { [id]: { retainedBy: { mainView: 1 } } } })
    const list = sessionsList(session('s1'))
    const s1 = chatTarget([hello])
    const s2 = chatTarget([hello])
    const h = harness(list, { s1, s2 })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { showCompactionNotice: true })
      list.set(session('s2'))
      s1.publish('append', [checkpoint])
      list.set(session('s1'))
      list.set(session('s1'))
      expect(shown).not.toHaveBeenCalled()

      // Independent sessions can use the same revision and event seq.
      list.set(session('s2'))
      list.set(session('s2'))
      s2.publish('append', [checkpoint])
      expect(document.body.textContent).toContain('earlier turns summarized')
      list.set(session('s2'))
      list.set(session('s1'))
      list.set(session('s2'))
      expect(shown.mock.calls).toEqual([[checkpoint.seq]])
    } finally { h.dispose() }
  })

  it('uses only the matching summary event for recall and notices, without persisting it', () => {
    const chat = chatTarget([hello])
    const h = harness(sessionsList(mainSession()), { s1: chat })
    const readWindow = chat.eventSource.getSnapshot
    chat.eventSource.getSnapshot = () => ({ ...readWindow(), entries: [
      { event: { type: 'compaction/summary', seq: 2, data: { summary: [{ type: 'text', text: 'ignored' }] } } },
      { event: { type: 'compaction/summary', seq: 3, data: { summary: [
        { type: 'text', text: 'first' }, { type: 'image' }, { type: 'text', text: ' second' },
      ] } } },
    ] })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { showCompactionNotice: true })
      chat.publish('append', [N({ kind: 'compaction', seq: 4, summaryEventSeq: 3 })])
      expect(document.body.textContent).toContain('first second')
      expect(pressArrowUp(composerElement()).defaultPrevented).toBe(true)
      expect(h.setDraft).toHaveBeenCalledWith('[compacted] first second')
      expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])
    } finally { h.dispose() }
  })

  it('leaves unavailable summaries out of recall and passes keys to the native handler', () => {
    const chat = chatTarget([N({ kind: 'compaction', seq: 5, summaryEventSeq: null }),
      N({ kind: 'compaction', seq: 6, summaryEventSeq: 2 })])
    const h = harness(sessionsList(mainSession()), { s1: chat })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0])
      const composer = composerElement()
      const native = vi.fn()
      composer.addEventListener('keydown', native)
      expect(pressArrowUp(composer).defaultPrevented).toBe(false)
      expect(native).toHaveBeenCalledTimes(1)
      expect(h.setDraft).not.toHaveBeenCalled()
    } finally { h.dispose() }
  })

  it('honors RC2 volatile settings before the form loads, refreshes and disposes subscriptions', () => {
    const h = harness(sessionsList(mainSession()), { s1: chatTarget([hello]) })
    const listeners = new Set<() => void>()
    let persist = false
    const ref = { get: () => persist, getSnapshot: () => persist, subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    } }
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0], { persistHistory: ref } as unknown as Parameters<typeof apply>[1])
      expect(loadEntries(localStorage, STORE_KEY)).toEqual([])
      persist = true
      for (const listen of listeners) listen()
      expect(loadEntries(localStorage, STORE_KEY)).toEqual(['hello'])
    } finally { h.dispose() }
    expect(listeners.size).toBe(0)
  })

  it('consumes a main-view arrow once and leaves embedded, foreign, sessionless and canceled input alone', () => {
    const h = harness(sessionsList(mainSession()), { s1: chatTarget([hello]) })
    try {
      apply(h.ctx as unknown as Parameters<typeof apply>[0])
      const composer = composerElement()
      const content = composer.parentElement!
      content.dataset.conversationContent = ''
      const native = vi.fn()
      composer.addEventListener('keydown', native)
      for (const [variant, id] of [['embedded', 's1'], ['main', 's2'], ['main', '']] as const) {
        content.dataset.conversationVariant = variant
        content.dataset.conversationSession = id
        expect(pressArrowUp(composer).defaultPrevented).toBe(false)
      }
      content.dataset.conversationSession = 's1'
      const canceled = new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true, bubbles: true })
      canceled.preventDefault()
      composer.dispatchEvent(canceled)
      expect(h.setDraft).not.toHaveBeenCalled()
      expect(pressArrowUp(composer).defaultPrevented).toBe(true)
      expect(native).toHaveBeenCalledTimes(4)
      expect(h.setDraft).toHaveBeenCalledExactlyOnceWith('hello')
    } finally { h.dispose() }
  })

  it('dispose drops the Chat-target and list subscriptions', () => {
    const list = sessionsList(mainSession())
    const chat = chatTarget([hello])
    const h = harness(list, { s1: chat })
    apply(h.ctx as unknown as Parameters<typeof apply>[0])
    expect(chat.subscriberCount()).toBe(1)

    h.dispose()
    expect(chat.subscriberCount()).toBe(0)
    expect(list.subscriberCount()).toBe(0)
  })
})
