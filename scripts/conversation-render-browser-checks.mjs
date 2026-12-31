import assert from 'node:assert/strict'

export async function checkConversationRenderTransitions(page, { menu, rightClick, selectAction, copiedText, screenshot }) {
  await page.evaluate(() => {
    window.__setContextLanguage('en')
    document.documentElement.classList.remove('dark')
    const fence = String.fromCharCode(96).repeat(3)
    Object.assign(window.__contextControls, {
      activeThreadId: 'render-fixture-thread', cwd: '/work/render', readOnly: false,
      liveOverlay: null, turnRunning: false, textAnimationsEnabled: false,
      editingMessageId: '', editingMessageTurnId: '', retryHistoryEdit: false, goalDisplay: null,
      historyDraft: 'Original inline history draft', implementDisabled: false,
      messages: [
        { id: 'old-prompt', turnId: 'render-old', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Original history question' },
        { id: 'old-note', turnId: 'render-old', turnIndex: 0, role: 'assistant', messageType: 'agentMessage', phase: 'commentary', text: 'Earlier public progress remains attached.' },
        { id: 'old-command', turnId: 'render-old', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun check old', commandExecution: { command: 'bun check old', cwd: '/work/render', status: 'completed', aggregatedOutput: 'Original old output\n', exitCode: 0, durationMs: 1500 } },
        { id: 'turn-summary:render-old', turnId: 'render-old', turnIndex: 0, role: 'system', messageType: 'worked', text: 'Worked for 12s' },
        { id: 'shared-answer', turnId: 'render-old', turnIndex: 0, role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Historical answer before late update.\n\n' + fence + 'ts\nconst historical = 1\n' + fence + '\n\n[relative source](src/menu.ts)' },
        { id: 'new-prompt', turnId: 'render-new', turnIndex: 1, role: 'user', messageType: 'userMessage', text: 'Newer separate question' },
        { id: 'shared-answer', turnId: 'render-new', turnIndex: 1, role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Newer answer with the same item ID stays separate.' },
        { id: 'plan', turnId: 'render-plan', turnIndex: 2, role: 'assistant', messageType: 'plan', text: 'Review the render boundary', plan: { steps: [{ step: 'Keep interactions reactive', status: 'pending' }] } },
      ],
    })
  })
  const message = (turn, id) => page.locator('[data-transcript-key=' + JSON.stringify(JSON.stringify(['render-fixture-thread', 'id:' + turn, id])) + ']')
  const oldAnswer = message('render-old', 'shared-answer')
  const newerAnswer = message('render-new', 'shared-answer')
  const oldPrompt = message('render-old', 'old-prompt')
  const oldWorked = page.locator('.conversation-item[data-turn-key="id:render-old"] [data-turn-disclosure-button]')
  const oldCommand = message('render-old', 'old-command').locator('.command-execution-row')
  const actions = () => menu.locator('[role="menuitem"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action')))
  const report = {}
  await oldAnswer.getByText('Historical answer before late update.', { exact: true }).waitFor()
  await newerAnswer.getByText('Newer answer with the same item ID stays separate.', { exact: true }).waitFor()
  await oldWorked.focus()
  await page.keyboard.press('Enter')
  await oldCommand.waitFor()
  await oldCommand.focus()
  await page.keyboard.press('Enter')
  await message('render-old', 'old-command').locator('.thread-tool-output-text').waitFor()
  assert.equal(await oldWorked.getAttribute('aria-expanded'), 'true')
  assert.equal(await oldCommand.getAttribute('aria-expanded'), 'true')

  const copyOld = oldAnswer.locator('.message-copy-button')
  let copies = await page.evaluate(() => window.__contextCopiedTexts.length)
  await copyOld.click()
  await page.waitForFunction(count => window.__contextCopiedTexts.length === count + 1, copies)
  assert.equal(await copyOld.getAttribute('data-copied'), 'true')
  assert.equal(await copyOld.getAttribute('aria-label'), 'Response copied')
  assert.ok((await copiedText()).startsWith('Historical answer before late update.'))
  assert.doesNotMatch(await copiedText(), /Newer answer/)
  await page.evaluate(() => window.__setContextLanguage('zh-CN'))
  await page.waitForFunction(() => document.querySelector('.message-copy-button[data-copied="true"]')?.getAttribute('aria-label') === '回复已复制')
  assert.equal(await oldWorked.innerText(), '用时 12秒')
  await page.waitForFunction(() => !document.querySelector('.message-copy-button[data-copied="true"]'))
  assert.equal(await copyOld.getAttribute('aria-label'), '复制回复')
  await page.evaluate(() => window.__setContextLanguage('en'))
  const copyCode = oldAnswer.locator('[data-code-copy]')
  copies = await page.evaluate(() => window.__contextCopiedTexts.length)
  await copyCode.click()
  await page.waitForFunction(count => window.__contextCopiedTexts.length === count + 1, copies)
  assert.equal(await copiedText(), 'const historical = 1')
  assert.equal(await copyCode.getAttribute('aria-label'), 'Code copied')
  await page.evaluate(() => window.__setContextLanguage('zh-CN'))
  await page.waitForFunction(() => document.querySelector('[data-code-copy][data-copied="true"]')?.getAttribute('aria-label') === '代码已复制')
  await page.waitForFunction(() => !document.querySelector('[data-code-copy][data-copied="true"]'))
  await page.evaluate(() => window.__setContextLanguage('en'))
  report.copyFeedbackAndLocale = true

  await page.evaluate(() => { window.__contextControls.goalDisplay = { userMessageKey: 'id:render-old\u0000old-prompt', answerMessageKey: 'id:render-old\u0000shared-answer', timeUsedSeconds: 12 } })
  await oldPrompt.locator('[data-goal-source]').waitFor()
  await oldAnswer.getByText('Goal achieved in 12s', { exact: true }).waitFor()
  await page.evaluate(() => { window.__contextControls.goalDisplay.timeUsedSeconds = 25 })
  await oldAnswer.getByText('Goal achieved in 25s', { exact: true }).waitFor()
  const implement = page.getByRole('button', { name: 'Implement plan', exact: true })
  assert.equal(await implement.isEnabled(), true)
  await page.evaluate(() => { window.__contextControls.implementDisabled = true })
  assert.equal(await implement.isDisabled(), true)
  await page.evaluate(() => { window.__contextControls.readOnly = true })
  await oldPrompt.locator('.message-edit-button').waitFor({ state: 'hidden' })
  await oldAnswer.locator('.message-fork-button').waitFor({ state: 'hidden' })
  await implement.waitFor({ state: 'hidden' })
  await rightClick(oldAnswer.locator('.message-text').first())
  assert.deepEqual(await actions(), ['copy-message'])
  await page.keyboard.press('Escape')
  await page.evaluate(() => { Object.assign(window.__contextControls, { readOnly: false, implementDisabled: false, editingMessageId: 'old-prompt', editingMessageTurnId: 'render-old' }) })
  const historyEditor = page.locator('[data-history-editor-fixture]')
  await historyEditor.waitFor()
  assert.equal(await historyEditor.count(), 1)
  assert.equal(await oldPrompt.getByText('Original history question', { exact: true }).count(), 0)
  await historyEditor.fill('Edited inline history draft')
  await page.evaluate(() => { window.__contextControls.messages = window.__contextControls.messages.slice() })
  assert.equal(await historyEditor.inputValue(), 'Edited inline history draft')
  await page.evaluate(() => { Object.assign(window.__contextControls, { editingMessageId: '', editingMessageTurnId: '' }) })
  await historyEditor.waitFor({ state: 'hidden' })
  await oldPrompt.getByText('Original history question', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.__contextControls.historyDraft), 'Edited inline history draft')
  await page.evaluate(() => { window.__contextControls.cwd = '/other/project' })
  await page.waitForFunction(() => [...document.querySelectorAll('a')].some(link => link.textContent === 'relative source' && link.getAttribute('href')?.includes('/other/project/src/menu.ts')))
  await rightClick(oldAnswer.getByRole('link', { name: 'relative source', exact: true }))
  await selectAction('copy-path')
  assert.equal(await copiedText(), '/other/project/src/menu.ts')
  report.goalReadonlyEditorAndCwd = true

  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [...controls.messages,
      { id: 'live-prompt', turnId: 'render-live', turnIndex: 3, role: 'user', messageType: 'userMessage', text: 'Live first request' },
      { id: 'live-note', turnId: 'render-live', turnIndex: 3, role: 'assistant', messageType: 'agentMessage', phase: 'commentary', text: 'Public live commentary is preserved.' },
      { id: 'live-before', turnId: 'render-live', turnIndex: 3, role: 'system', messageType: 'commandExecution', text: 'bun before steer', commandExecution: { command: 'bun before steer', status: 'inProgress', aggregatedOutput: 'Before steer partial output\n', exitCode: null } },
    ]
    controls.turnRunning = true
    controls.liveOverlay = { turnId: 'render-live', activityLabel: 'Working', errorText: '' }
  })
  const beforeSteer = message('render-live', 'live-before').locator('.command-execution-row')
  await beforeSteer.waitFor()
  await page.evaluate(() => { window.__contextControls.textAnimationsEnabled = true })
  await beforeSteer.locator('.thinking-shimmer.is-active').waitFor()
  await page.evaluate(() => { window.__contextControls.textAnimationsEnabled = false })
  await beforeSteer.locator('.thinking-shimmer.is-active').waitFor({ state: 'hidden' })
  await beforeSteer.focus()
  await page.keyboard.press('Enter')
  await message('render-live', 'live-before').locator('.thread-tool-output-text').waitFor()
  await page.evaluate(() => { window.__contextEntryUpdates = {} })
  for (let tick = 1; tick <= 4; tick++) {
    await page.evaluate(value => {
      const controls = window.__contextControls
      controls.messages = controls.messages.map(item => item.id === 'live-note' && item.turnId === 'render-live'
        ? { ...item, text: 'Public live commentary update ' + value } : item)
    }, tick)
    await message('render-live', 'live-note').getByText('Public live commentary update ' + tick, { exact: true }).waitFor()
  }
  const updateCounts = await page.evaluate(() => window.__contextEntryUpdates)
  const historyUpdates = Object.entries(updateCounts).filter(([key]) => ['render-old', 'render-new', 'render-plan'].includes(JSON.parse(key)[0]))
  assert.deepEqual(historyUpdates, [], 'tail-only updates do not rerender unchanged historical entry bodies')
  assert.ok(Object.entries(updateCounts).some(([key, count]) => JSON.parse(key)[0] === 'render-live' && count >= 4), 'live entry body continues rendering every distinct update')
  report.entryUpdates = updateCounts

  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = controls.messages.map(item => item.turnId === 'render-old' && item.id === 'shared-answer'
      ? { ...item, text: 'Historical answer after late update.' }
      : item.turnId === 'render-old' && item.id === 'old-command'
        ? { ...item, commandExecution: { ...item.commandExecution, status: 'failed', exitCode: 7, aggregatedOutput: 'Late older output\n' } } : item)
  })
  await oldAnswer.getByText('Historical answer after late update.', { exact: true }).waitFor()
  await newerAnswer.getByText('Newer answer with the same item ID stays separate.', { exact: true }).waitFor()
  await message('render-old', 'old-command').getByText('Late older output', { exact: true }).waitFor()
  assert.equal(await message('render-old', 'old-command').getAttribute('data-status'), 'failed')
  assert.match(await oldCommand.innerText(), /Exit 7/)
  await rightClick(oldAnswer.locator('.message-text').first())
  await selectAction('copy-message')
  assert.equal(await copiedText(), 'Historical answer after late update.')
  await rightClick(oldAnswer.locator('.message-text').first())
  await selectAction('quote-message')
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), { action: 'quote', payload: { threadId: 'render-fixture-thread', text: 'Historical answer after late update.' } })
  assert.equal(await oldWorked.getAttribute('aria-expanded'), 'true')
  assert.equal(await oldCommand.getAttribute('aria-expanded'), 'true')
  report.lateHistoryAndSameId = true

  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [...controls.messages,
      { id: 'live-steer', turnId: 'render-live', turnIndex: 3, role: 'user', messageType: 'userMessage', text: 'Steer toward the second check' },
      { id: 'live-after', turnId: 'render-live', turnIndex: 3, role: 'system', messageType: 'commandExecution', text: 'bun after steer', commandExecution: { command: 'bun after steer', status: 'inProgress', aggregatedOutput: 'After steer partial output\n', exitCode: null } },
    ]
  })
  const afterSteer = message('render-live', 'live-after').locator('.command-execution-row')
  await afterSteer.waitFor()
  await afterSteer.focus()
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [...controls.messages, { id: 'live-final', turnId: 'render-live', turnIndex: 3, role: 'assistant', messageType: 'agentMessage.live', phase: 'final_answer', text: 'Final live result after steering.' }]
  })
  await page.locator('.conversation-item[data-turn-key="id:render-live"] [data-turn-disclosure-button]').first().waitFor()
  await page.waitForFunction(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLButtonElement) || !active.isConnected || active.closest('[inert]') || !active.closest('[data-turn-key="id:render-live"]')) return false
    const item = active.closest('[data-transcript-key]')?.getAttribute('data-transcript-key')
    return item ? JSON.parse(item)[2] === 'live-after' : active.getAttribute('data-turn-disclosure-button') === 'activity:live-after'
  })
  assert.equal(await message('render-live', 'live-steer').count(), 1)
  assert.equal(await message('render-live', 'live-final').count(), 1)
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = controls.messages.map(item => item.turnId === 'render-live' && item.commandExecution ? { ...item, commandExecution: { ...item.commandExecution, status: 'completed', exitCode: 0 } } : item)
    controls.messages.push({ id: 'turn-summary:render-live', turnId: 'render-live', turnIndex: 3, role: 'system', messageType: 'worked', text: 'Worked for 8s' })
    controls.liveOverlay = null
    controls.turnRunning = false
  })
  await message('render-live', 'live-final').getByText('Final live result after steering.', { exact: true }).waitFor()
  assert.equal(await beforeSteer.getAttribute('aria-expanded'), 'true', 'explicitly opened command survives final Worked regrouping')
  const order = await page.locator('.conversation-item[data-turn-key="id:render-live"]').evaluateAll(rows => rows.flatMap(row => [...row.querySelectorAll('[data-transcript-key]')].map(item => JSON.parse(item.getAttribute('data-transcript-key'))[2])))
  for (const [first, second] of [['live-prompt', 'live-before'], ['live-before', 'live-steer'], ['live-steer', 'live-final']]) assert.ok(order.indexOf(first) >= 0 && order.indexOf(first) < order.indexOf(second), 'steered work keeps source order')
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [...controls.messages,
      { id: 'stop-prompt', turnId: 'render-stop', turnIndex: 4, role: 'user', messageType: 'userMessage', text: 'Interrupted check request' },
      { id: 'stop-note', turnId: 'render-stop', turnIndex: 4, role: 'assistant', messageType: 'agentMessage', phase: 'commentary', text: 'Interrupted public commentary remains.' },
      { id: 'stop-command', turnId: 'render-stop', turnIndex: 4, role: 'system', messageType: 'commandExecution', text: 'bun interrupted', commandExecution: { command: 'bun interrupted', status: 'inProgress', aggregatedOutput: 'Stopped command partial output\n', exitCode: null } },
    ]
    controls.liveOverlay = { turnId: 'render-stop', activityLabel: 'Working', errorText: '' }
    controls.turnRunning = true
  })
  const stopCommand = message('render-stop', 'stop-command').locator('.command-execution-row')
  await stopCommand.waitFor()
  await stopCommand.click()
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = controls.messages.map(item => item.turnId === 'render-stop' && item.commandExecution ? { ...item, commandExecution: { ...item.commandExecution, status: 'interrupted' } } : item)
    controls.messages.push({ id: 'turn-summary:render-stop', turnId: 'render-stop', turnIndex: 4, role: 'system', messageType: 'worked', text: 'You stopped after 3s' })
    controls.liveOverlay = null
    controls.turnRunning = false
  })
  await message('render-stop', 'stop-note').getByText('Interrupted public commentary remains.', { exact: true }).waitFor()
  await message('render-stop', 'stop-command').getByText('Stopped command partial output', { exact: true }).waitFor()
  await page.locator('.conversation-item[data-turn-key="id:render-stop"] [data-turn-status="stopped"]').waitFor()
  assert.equal(await stopCommand.getAttribute('aria-expanded'), 'true')
  report.steeringFocusAndStoppedPartials = true
  await screenshot('render-state-transitions.png')
  report.historyTransitions = await checkHistoryTransitions(page, oldAnswer, historyEditor)
  report.messageRail = await checkMessageRail(page)
  report.scrollIntent = await checkConversationScrollIntent(page)
  report.streamTail = await checkStreamTail(page, selectAction, copiedText)
  report.liveActivityOwnership = await checkLiveActivityOwnership(page)
  report.overlappingProgress = await checkOverlappingProgress(page)
  return report
}

async function checkHistoryTransitions(page, oldAnswer, historyEditor) {
  const original = await oldAnswer.elementHandle()
  const settled = page.locator('.conversation-item[data-turn-key="id:render-live"]').filter({ hasText: 'Final live result after steering.' })
  assert.equal(await settled.getAttribute('data-message-type'), 'agentMessage.live')
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages.find(message => message.id === 'live-final').messageType = 'agentMessage'
  })
  assert.equal(await settled.getAttribute('data-message-type'), 'agentMessage', 'an in-place completion updates the outer row')

  const diff = page.locator('.conversation-item-turn-diff[data-turn-key="id:render-old"]')
  await page.evaluate(() => {
    window.__contextControls.messages.push({
      id: 'late-diff', turnId: 'render-old', turnIndex: 0, role: 'system', messageType: 'turnDiff', text: '',
      fileChanges: [{ path: 'src/first.ts', operation: 'update', diff: '+first', addedLineCount: 1, removedLineCount: 0 }],
    })
  })
  await diff.getByText('Edited first.ts', { exact: true }).waitFor()
  assert.equal(await diff.evaluate((row, answer) => row.previousElementSibling?.contains(answer), original), true,
    'a late diff sits immediately after the correct answer despite duplicate item IDs')
  const undo = diff.locator('.file-change-undo')
  assert.equal(await undo.isEnabled(), true)
  await page.evaluate(() => {
    const snapshot = window.__contextControls.messages.at(-1)
    Object.assign(snapshot.fileChanges[0], { path: 'src/second.ts', diff: '+one\n+two', addedLineCount: 2 })
  })
  await diff.getByText('Edited second.ts', { exact: true }).waitFor()
  assert.equal(await diff.locator('[data-tone="add"]').innerText(), '+2')
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.turnRunning = true
    controls.liveOverlay = { turnId: 'render-next', activityLabel: 'Writing response', errorText: '' }
    controls.messages.push({ id: 'next-reply', turnId: 'render-next', turnIndex: 5, role: 'assistant', messageType: 'agentMessage.live', phase: 'final_answer', text: 'New response' })
  })
  assert.equal(await undo.isDisabled(), true, 'an unchanged historical diff follows current undo availability')
  await page.evaluate(() => { window.__contextControls.messages.find(message => message.id === 'late-diff').fileChanges.length = 0 })
  assert.equal(await diff.count(), 0, 'an empty snapshot removes the previous diff without any visible message changing')
  await page.evaluate(() => {
    Object.assign(window.__contextControls, { editingMessageId: 'old-prompt', editingMessageTurnId: 'render-old' })
  })
  await historyEditor.fill('Draft survives a new response')
  const editor = await historyEditor.evaluateHandle(field => {
    field.setSelectionRange(6, 14, 'backward')
    return field
  })
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages.unshift({ id: 'shared-answer', turnId: 'render-prepend', role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Previous page answer' })
    controls.messages = controls.messages.map(message => message.id === 'next-reply' ? { ...message, text: message.text + ' continues' } : message)
  })
  await page.getByText('Previous page answer', { exact: true }).waitFor()
  await page.getByText('New response continues', { exact: true }).waitFor()
  assert.equal(await oldAnswer.evaluate((current, previous) => current === previous, original), true, 'the original answer remains mounted')
  const editorState = await historyEditor.evaluate((field, previous) => [field === previous, field === document.activeElement,
    field.value, field.selectionStart, field.selectionEnd, field.selectionDirection], editor)
  assert.deepEqual(editorState, [true, true, 'Draft survives a new response', 6, 14, 'backward'],
    'a history prepend and streaming update preserve the focused inline editor and its selection')
  await editor.dispose()
  await original.dispose()
  await page.evaluate(() => { Object.assign(window.__contextControls, { editingMessageId: '', editingMessageTurnId: '' }) })
  return { settledInPlace: true, lateDiffUpdatedAndRemoved: true, editorSelectionRetained: true }
}

async function checkOverlappingProgress(page) {
  await page.evaluate(() => {
    const turn = { turnId: 'overlap-turn', turnIndex: 0 }
    const command = (id, status = 'completed') => ({
      ...turn, id, role: 'system', messageType: 'commandExecution', text: 'bun ' + id,
      commandExecution: { command: 'bun ' + id, status, aggregatedOutput: '', exitCode: status === 'completed' ? 0 : null },
    })
    Object.assign(window.__contextControls, {
      activeThreadId: 'overlap-thread', turnRunning: true, textAnimationsEnabled: true,
      liveOverlay: { turnId: turn.turnId, activityLabel: 'Running command', errorText: '' },
      messages: [
        command('inspect'),
        { ...turn, id: 'reply', role: 'assistant', messageType: 'agentMessage.live', phase: 'final_answer', text: 'Earlier reply' },
        command('build'), command('check', 'inProgress'),
      ],
    })
  })
  const group = page.locator('[data-activity-group="activity:build"]')
  const toggle = group.locator('.activity-group-toggle')
  const active = page.locator('.conversation-list .thinking-shimmer.is-active')
  await toggle.click()
  await group.locator('.command-execution[data-status="inProgress"]').waitFor()
  await toggle.click()
  await group.locator('.command-execution').first().waitFor({ state: 'detached' })
  await toggle.focus()
  const frames = await toggle.evaluate(async button => {
    const controls = window.__contextControls
    const list = button.closest('.conversation-list')
    const group = button.closest('.activity-group')
    const shimmer = button.querySelector('.thinking-shimmer.is-active')
    const samples = []
    for (let tick = 1; tick <= 6; tick++) {
      const writing = tick % 2 === 1
      controls.liveOverlay = { ...controls.liveOverlay, activityLabel: writing ? 'Writing response' : 'Running command' }
      controls.messages = controls.messages.map(message => {
        if (writing && message.id === 'reply') return { ...message, text: message.text + ' ' + tick }
        if (!writing && message.id === 'check') return { ...message, commandExecution: { ...message.commandExecution, aggregatedOutput: 'Output ' + tick } }
        return message
      })
      await new Promise(resolve => requestAnimationFrame(resolve))
      samples.push({
        focused: button.isConnected && button === document.activeElement,
        folded: button.getAttribute('aria-expanded') === 'false' && !group.querySelector('.command-execution'),
        sameHeading: !!shimmer && shimmer === button.querySelector('.thinking-shimmer.is-active'),
        label: button.querySelector('.activity-group-label .thinking-shimmer-text')?.textContent,
        activeCount: list.querySelectorAll('.thinking-shimmer.is-active').length,
        reply: list.querySelector('.message-text-flow .message-text')?.textContent,
      })
    }
    return samples
  })
  for (const [index, frame] of frames.entries()) {
    assert.deepEqual(frame, {
      focused: true, folded: true, sameHeading: true, label: 'Running bun check', activeCount: 1,
      reply: ['Earlier reply 1', 'Earlier reply 1 3', 'Earlier reply 1 3 5'][Math.floor(index / 2)],
    }, 'separate answer and command updates keep the live heading stable on frame ' + (index + 1))
  }
  await page.evaluate(() => {
    window.__contextControls.pendingRequests = [{
      id: 1, method: 'item/commandExecution/requestApproval', threadId: 'overlap-thread', turnId: 'overlap-turn',
      itemId: 'check', receivedAtIso: '2026-12-31T00:00:00Z', params: {},
    }]
  })
  await active.waitFor({ state: 'detached' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await page.evaluate(() => { window.__contextControls.pendingRequests = [] })
  await toggle.locator('.thinking-shimmer.is-active').waitFor()
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.liveOverlay = { ...controls.liveOverlay, activityLabel: 'Writing response' }
    controls.messages.push({ ...controls.messages.find(message => message.id === 'reply'), id: 'later', text: 'A later answer takes over.' })
  })
  await page.getByText('A later answer takes over.', { exact: true }).waitFor()
  assert.equal(await active.count(), 0, 'a genuinely later response supersedes the command heading')
  return { stableFrames: frames.length, waitingPaused: true, laterAnswerCleared: true }
}

async function checkLiveActivityOwnership(page) {
  await page.evaluate(() => {
    Object.assign(window.__contextControls, {
      activeThreadId: 'render-owner-fixture', turnRunning: true, textAnimationsEnabled: true,
      liveOverlay: { turnId: 'owner-old', activityLabel: 'Running command', errorText: '' },
      messages: [
        { id: 'owner-prompt', turnId: 'owner-prior', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Earlier request' },
        { id: 'owner-answer', turnId: 'owner-prior', turnIndex: 0, role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Earlier answer remains forkable.' },
        { id: 'shared-progress-call', turnId: 'owner-old', turnIndex: 1, role: 'system', messageType: 'commandExecution', text: 'bun shared progress call', commandExecution: { command: 'bun shared progress call', status: 'inProgress', aggregatedOutput: 'Older turn output\n', exitCode: null } },
      ],
    })
  })
  const oldCommand = page.locator('.conversation-item[data-turn-key="id:owner-old"] .command-execution-row')
  await oldCommand.locator('.thinking-shimmer.is-active').waitFor()
  const originalCommand = await oldCommand.elementHandle()
  const fork = page.locator('.conversation-item[data-turn-key="id:owner-prior"] .message-fork-button')
  await fork.click()
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'fork', payload: { threadId: 'render-owner-fixture', turnIndex: 0 },
  })
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages.push({
      id: 'shared-progress-call', turnId: 'owner-new', turnIndex: 2, role: 'system', messageType: 'commandExecution', text: 'bun check current',
      commandExecution: { command: 'bun check current', status: 'inProgress', aggregatedOutput: 'Current turn output\n', exitCode: null },
    })
    controls.liveOverlay = { turnId: 'owner-new', activityLabel: 'Running command', errorText: '' }
  })
  const newCommand = page.locator('.conversation-item[data-turn-key="id:owner-new"] .command-execution-row')
  await newCommand.locator('.thinking-shimmer.is-active').waitFor()
  assert.equal(await oldCommand.evaluate((button, original) => button === original, originalCommand), true, 'the previous command remains mounted')
  await originalCommand.dispose()
  assert.equal(await oldCommand.locator('.thinking-shimmer.is-active').count(), 0, 'a reused tool ID does not animate both turns')
  await page.evaluate(() => {
    for (const message of window.__contextControls.messages) message.turnIndex += 5
  })
  await fork.click()
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'fork', payload: { threadId: 'render-owner-fixture', turnIndex: 5 },
  }, 'fork follows the new turn index even when every answer keeps its original ID')

  await page.evaluate(() => {
    window.__contextControls.messages = [{
      id: 'image-progress', turnId: 'image-owner', turnIndex: 0, role: 'system', messageType: 'imageGeneration', text: '',
      toolCall: { kind: 'generic', name: 'Image generation', status: 'inProgress' },
    }]
    window.__contextControls.liveOverlay = { turnId: 'image-owner', activityLabel: 'Calling tool', errorText: '' }
  })
  const imageProgress = page.locator('.thread-image-generation[data-status="inProgress"] .thinking-shimmer.is-active')
  assert.equal(await imageProgress.locator('.thinking-shimmer-text').innerText(), 'Generating image')
  assert.equal(await page.locator('.conversation-list .thinking-shimmer.is-active').count(), 1, 'the image owns progress without a second status row')

  return { duplicateToolId: 'only live turn shimmers after reassignment', priorTurnForkIndex: 5, imageGenerationProgress: true }
}

async function checkMessageRail(page) {
  await page.evaluate(() => {
    Object.assign(window.__contextControls, {
      activeThreadId: 'rail-fixture', turnRunning: true,
      liveOverlay: { turnId: 'rail-5', activityLabel: 'Working', errorText: '' },
      messages: Array.from({ length: 5 }, (_, turnIndex) => {
        const n = turnIndex + 1
        const turn = { turnIndex, turnId: 'rail-' + n }
        return [
          { ...turn, id: 'prompt-' + n, role: 'user', messageType: 'userMessage', text: 'Question ' + n },
          { ...turn, id: 'answer-' + n, role: 'assistant', phase: 'final_answer', messageType: n === 5 ? 'agentMessage.live' : 'agentMessage',
            text: n === 5 ? 'Answer 5' : Array.from({ length: 16 }, (_, line) => 'Answer ' + n + ' line ' + line).join('\n\n') },
        ]
      }).flat(),
    })
  })
  const rail = page.locator('.thread-message-rail')
  const ticks = rail.locator('.thread-message-tick')
  const latest = ticks.last()
  const preview = rail.locator('.thread-message-preview')
  await rail.locator('[data-position="5"][aria-current="location"]').waitFor()
  assert.equal(await ticks.count(), 5)
  await latest.hover()
  await preview.getByText('Question 5', { exact: true }).waitFor()
  assert.equal(await preview.locator('.thread-message-preview-answer').innerText(), 'Answer 5')
  await page.evaluate(() => {
    const messages = window.__contextControls.messages
    messages[messages.length - 1] = { ...messages.at(-1), text: 'Answer 5 continues' }
  })
  await preview.getByText('Answer 5 continues', { exact: true }).waitFor()
  await latest.focus()
  const focused = await latest.elementHandle()
  await page.evaluate(() => { window.__contextControls.messages.at(-1).text += ' streaming' })
  await preview.getByText('Answer 5 continues streaming', { exact: true }).waitFor()
  assert.equal(await focused.evaluate(button => button === document.activeElement && button.tabIndex === 0
    && button.getAttribute('aria-current') === 'location'), true, 'streaming preserves the focused current tick')
  await focused.dispose()

  // Confirm a historical turn in place while the last prompt still has focus.
  await page.evaluate(() => {
    for (const message of window.__contextControls.messages) {
      if (message.turnId === 'rail-3') message.turnId = 'confirmed-3'
    }
  })
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await preview.getByText('Question 3', { exact: true }).waitFor()
  assert.match(await preview.locator('.thread-message-preview-answer').innerText(), /^Answer 3 line 0/)
  const third = ticks.nth(2)
  assert.equal(await third.evaluate(button => button === document.activeElement), true)
  const row = page.locator('.conversation-item[data-role="user"][data-turn-key="id:confirmed-3"]')
  assert.equal(await third.getAttribute('data-entry-key'), await row.getAttribute('data-entry-key'))
  const offset = () => row.evaluate(element => {
    const list = element.closest('.conversation-list')
    const box = element.getBoundingClientRect()
    return box.top + box.height / 2 - list.getBoundingClientRect().top - list.clientHeight / 2
  })
  const before = await offset()
  assert.ok(before < -540, 'the rekeyed prompt starts offscreen above the reader')
  await page.keyboard.press('Enter')
  await rail.locator('[data-position="3"][aria-current="location"]').waitFor()
  await preview.waitFor({ state: 'hidden' })
  const after = await offset()
  assert.ok(Math.abs(after) <= 1, 'keyboard jump centers the rekeyed user prompt')
  return { hoverUpdated: true, focusedTickRetained: true, rekeyedPromptOffsetBefore: before, rekeyedPromptOffsetAfter: after }
}

async function checkStreamTail(page, selectAction, copiedText) {
  const selected = '保留这段 👩🏽‍💻'
  const initial = '正文'.repeat(2048) + selected
  const continuation = '续'.repeat(1023) + '🧑‍🚀继续'
  const marker = '检查'.repeat(2048) + '进度'
  await page.evaluate(text => {
    Object.assign(window.__contextControls, {
      activeThreadId: 'tail-thread', turnRunning: true,
      liveOverlay: { turnId: 'tail-turn', activityLabel: 'Working', errorText: '' },
      messages: [{ id: 'tail', turnId: 'tail-turn', role: 'assistant', messageType: 'agentMessage.live', phase: 'final_answer', text }],
    })
  }, initial + '\n\n' + marker)
  const paragraphs = page.locator('.conversation-list .message-text-flow .message-text')
  const first = paragraphs.first()
  const prefix = await first.evaluateHandle((element, selected) => {
    element.tabIndex = -1
    element.focus()
    const span = element.querySelector('span')
    const tail = span.lastChild
    document.getSelection().setBaseAndExtent(tail, tail.length, tail, tail.length - selected.length)
    return span.firstChild
  }, selected)
  await page.evaluate(text => {
    const controls = window.__contextControls
    controls.messages = [{ ...controls.messages[0], text }]
  }, initial + continuation + '\n\n' + marker)
  await page.waitForFunction(() => document.querySelector('.message-text-flow .message-text')?.textContent.endsWith('继续'))
  assert.equal(await first.innerText(), initial + continuation, 'long text continues without added whitespace or lost graphemes')
  assert.equal(await first.evaluate((element, node) => element.contains(node), prefix), true, 'finished prefix stays mounted')
  await prefix.dispose()
  assert.equal(await page.evaluate(() => document.getSelection().toString()), selected, 'backward selection survives a tail append')
  await page.keyboard.press('Shift+F10')
  await selectAction('copy-selection')
  assert.equal(await copiedText(), selected)

  // Retract an append in a separate Vue update, before the batch timer runs.
  // The second long paragraph flushes after that timer would have fired.
  const updated = await page.evaluate(async () => {
    document.getSelection().removeAllRanges()
    const controls = window.__contextControls
    const message = controls.messages[0]
    window.__contextEntryUpdates = {}
    controls.messages = [{ ...message, text: message.text.replace('继续', '继续撤回') }]
    await Promise.resolve()
    const rendered = Object.keys(window.__contextEntryUpdates).length > 0
    controls.messages = [{ ...message, text: message.text + '已提交' }]
    return rendered
  })
  assert.ok(updated, 'the pending version reached the conversation before its correction')
  await page.waitForFunction(() => document.querySelector('.message-text-flow')?.textContent.endsWith('已提交'))
  assert.equal(await paragraphs.last().innerText(), marker + '已提交')
  assert.equal(await first.innerText(), initial + continuation, 'the withdrawn suffix must not reappear')

  // Rewrite a suffix that has already reached the DOM. Keep one endpoint in
  // the first chunk and the other in the unchanged part of the edited chunk.
  const last = paragraphs.last()
  const originalStart = await last.evaluateHandle(element => {
    const span = element.querySelector('span')
    const start = span.firstChild
    const end = span.lastChild
    document.getSelection().setBaseAndExtent(end, 2, start, 1)
    const controls = window.__contextControls
    const message = controls.messages[0]
    controls.messages = [{ ...message, text: message.text.replace('已提交', '已确认') }]
    return start
  })
  await page.waitForFunction(() => document.querySelector('.message-text-flow')?.textContent.endsWith('已确认'))
  assert.equal(await last.innerText(), marker + '已确认')
  const endpoints = await last.evaluate((element, start) => {
    const selection = document.getSelection()
    return [selection.anchorNode === element.querySelector('span').lastChild, selection.anchorOffset,
      selection.focusNode === start && element.contains(start), selection.focusOffset, selection.toString()]
  }, originalStart)
  await originalStart.dispose()
  assert.deepEqual(endpoints, [true, 2, true, 1, marker.slice(1)], 'visible tail edits preserve the backward selection across chunks')

  // Shrink a displayed chunk through the middle of its selection.
  await last.evaluate(element => {
    const tail = element.querySelector('span').lastChild
    document.getSelection().setBaseAndExtent(tail, tail.length, tail, 1)
    const controls = window.__contextControls
    const message = controls.messages[0]
    controls.messages = [{ ...message, text: message.text.replace('已确认', '') }]
  })
  await page.waitForFunction(() => document.querySelector('.message-text-flow')?.textContent.endsWith('进度'))
  assert.equal(await last.innerText(), marker)
  assert.equal(await page.evaluate(() => document.getSelection().toString()), '度', 'deletion keeps the surviving selected text')

  // Replace the ZWJ emoji that straddles the nominal 1024-unit boundary.
  await first.evaluate(element => {
    const span = element.querySelector('span')
    const astronaut = [...span.childNodes].find(node => node.data.endsWith('🧑‍🚀'))
    document.getSelection().setBaseAndExtent(astronaut, astronaut.length, astronaut, 1022)
    const controls = window.__contextControls
    const message = controls.messages[0]
    controls.messages = [{ ...message, text: message.text.replace('🧑‍🚀继续', '🧑‍🔬更新') }]
  })
  await page.waitForFunction(() => document.querySelector('.message-text-flow .message-text')?.textContent.endsWith('更新'))
  assert.equal(await first.innerText(), initial + continuation.replace('🧑‍🚀继续', '🧑‍🔬更新'))
  assert.equal(await page.evaluate(() => document.getSelection().toString()), '续', 'a replaced grapheme must not leave a partial emoji selected')
  return { selectionCopied: true, prefixPreserved: true, correctionPreserved: true, visibleCorrectionSelection: true, truncatedSelection: true, graphemeCorrection: true }
}

/** An explicit away gesture remains authoritative when a new tail item arrives. */
async function checkConversationScrollIntent(page) {
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const list = page.locator('.conversation-list')
  await page.evaluate(() => {
    Object.assign(window.__contextControls, {
      activeThreadId: 'scroll-short-fixture', goalDisplay: null, readOnly: false,
      editingMessageId: '', editingMessageTurnId: '', turnRunning: true, textAnimationsEnabled: false,
      liveOverlay: { turnId: 'scroll-short-turn', activityLabel: 'Working', errorText: '' },
      messages: [{ id: 'short-note', turnId: 'scroll-short-turn', role: 'assistant', messageType: 'agentMessage.live', phase: 'commentary', text: 'A short first response.' }],
    })
  })
  await list.getByText('A short first response.', { exact: true }).waitFor()
  await settle()
  assert.equal(await list.evaluate(element => element.scrollHeight > element.clientHeight), false, 'short-list gesture starts with no overflow')
  await list.scrollIntoViewIfNeeded()
  let listBounds = await list.boundingBox()
  assert.ok(listBounds)
  await page.mouse.move(listBounds.x + 12, listBounds.y + listBounds.height / 2)
  await page.mouse.wheel(0, -60)
  await settle()
  assert.equal(await list.getAttribute('data-following'), 'true', 'an ineffective away wheel on a short list keeps first-response following')
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = controls.messages.map(message => ({ ...message, text: Array.from({ length: 44 }, (_, line) => 'First response grows after an ineffective wheel ' + line).join('\n\n') }))
  })
  await list.getByText('First response grows after an ineffective wheel 43', { exact: true }).waitFor()
  await settle()
  assert.ok(await list.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop <= 1), 'the first growing response still reaches the bottom')
  await page.evaluate(() => {
    const controls = window.__contextControls
    Object.assign(controls, {
      activeThreadId: 'scroll-intent-fixture', goalDisplay: null, readOnly: false,
      editingMessageId: '', editingMessageTurnId: '', turnRunning: true,
      liveOverlay: { turnId: 'scroll-intent-turn', activityLabel: 'Working', errorText: '' },
      textAnimationsEnabled: false,
      messages: [
        { id: 'scroll-user', turnId: 'scroll-intent-turn', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Keep my reading position while appending work.' },
        { id: 'scroll-earlier-note', turnId: 'scroll-intent-turn', turnIndex: 0, role: 'assistant', messageType: 'agentMessage.live', phase: 'commentary', text: 'An earlier item remains in progress while I read.' },
        { id: 'scroll-note', turnId: 'scroll-intent-turn', turnIndex: 0, role: 'assistant', messageType: 'agentMessage.live', phase: 'commentary', text: Array.from({ length: 44 }, (_, line) => 'Scroll marker ' + line + ': Stable text remains at this screen position.').join('\n\n') },
      ],
    })
  })
  await list.getByText('Scroll marker 43: Stable text remains at this screen position.', { exact: true }).waitFor()
  await list.scrollIntoViewIfNeeded()
  await list.evaluate(element => { element.scrollTop = element.scrollHeight })
  await page.waitForFunction(() => document.querySelector('.conversation-list')?.getAttribute('data-following') === 'true')
  const bounds = await list.boundingBox()
  assert.ok(bounds)
  await page.mouse.move(bounds.x + 12, bounds.y + bounds.height / 2)
  await page.mouse.wheel(0, -60)
  await page.waitForFunction(() => {
    const element = document.querySelector('.conversation-list')
    const gap = element.scrollHeight - element.clientHeight - element.scrollTop
    return gap > 10 && gap < 96 && element.getAttribute('data-following') === 'false'
  })
  const marker = list.getByText('Scroll marker 40: Stable text remains at this screen position.', { exact: true })
  const before = await marker.evaluate(element => {
    const viewport = element.closest('.conversation-list').getBoundingClientRect()
    const bounds = element.getBoundingClientRect()
    return { top: bounds.top, visible: bounds.top >= viewport.top && bounds.bottom <= viewport.bottom }
  })
  assert.equal(before.visible, true, 'scroll regression marker starts inside the transcript viewport')
  assert.equal(await page.locator('.jump-to-latest-button').isVisible(), false, 'near-bottom button visibility is independent from follow intent')
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [
      ...controls.messages.map(message => message.id === 'scroll-note' ? { ...message, text: message.text + '\n\nA genuine continuation to the existing item.' } : message),
      { id: 'scroll-steer', turnId: 'scroll-intent-turn', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'A new instruction must not pull a reader to the bottom.' },
    ]
  })
  await list.getByText('A new instruction must not pull a reader to the bottom.', { exact: true }).waitFor({ state: 'attached' })
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const after = await marker.evaluate(element => element.getBoundingClientRect().top)
  assert.ok(Math.abs(after - before.top) <= 1, 'explicit upward scroll preserves the visible marker after new tail and existing text growth')
  assert.equal(await list.getAttribute('data-following'), 'false')
  const beforeEarlierGrowth = await marker.evaluate(element => element.getBoundingClientRect().top)
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = controls.messages.map(message => message.id === 'scroll-earlier-note'
      ? { ...message, text: message.text + '\n\n' + Array.from({ length: 8 }, (_, line) => 'Earlier in-progress item grows above the reading anchor ' + line).join('\n\n') }
      : message)
  })
  await list.getByText('Earlier in-progress item grows above the reading anchor 7', { exact: true }).waitFor({ state: 'attached' })
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const afterEarlierGrowth = await marker.evaluate(element => element.getBoundingClientRect().top)
  assert.ok(Math.abs(afterEarlierGrowth - beforeEarlierGrowth) <= 1, 'growth of an existing message above the reading marker preserves its pixel position')
  const jump = page.locator('.jump-to-latest-button')
  await jump.waitFor({ state: 'visible' })
  await jump.click()
  await page.waitForFunction(() => document.querySelector('.conversation-list')?.getAttribute('data-following') === 'true')
  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [...controls.messages, { id: 'scroll-answer', turnId: 'scroll-intent-turn', turnIndex: 0, role: 'assistant', messageType: 'agentMessage.live', phase: 'commentary', text: 'Explicit jump resumes following.' }]
  })
  await list.getByText('Explicit jump resumes following.', { exact: true }).waitFor()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const gap = await list.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)
  assert.ok(gap <= 1, 'a deliberate return to latest follows the next output')
  // Deliver wheel intent and a queued content patch in the same browser task,
  // before any native scroll event can report actual movement. The real wheel
  // case above separately proves natural input; this checks the event ordering.
  const earlyAway = await list.evaluate(async element => {
    const top = element.scrollTop
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -20 }))
    const controls = window.__contextControls
    controls.messages = [...controls.messages, { id: 'early-away-tail', turnId: 'scroll-intent-turn', role: 'assistant', messageType: 'agentMessage.live', phase: 'commentary', text: 'Queued output must respect an away gesture before native scrolling.' }]
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    return { topBefore: top, topAfter: element.scrollTop, following: element.getAttribute('data-following') }
  })
  assert.equal(earlyAway.following, 'false', 'away intent pauses following before the native scroll event')
  assert.ok(Math.abs(earlyAway.topAfter - earlyAway.topBefore) <= 1, 'queued output cannot preempt pending away movement')

  await page.evaluate(() => {
    const controls = window.__contextControls
    controls.messages = [...controls.messages, {
      id: 'nested-command', turnId: 'scroll-intent-turn', role: 'system', messageType: 'commandExecution', text: 'bun nested-scroll-check',
      commandExecution: { command: 'bun nested-scroll-check', status: 'inProgress', aggregatedOutput: Array.from({ length: 160 }, (_, line) => 'Nested output line ' + line).join('\n'), exitCode: null },
    }]
  })
  const command = list.locator('.command-execution-row')
  await command.waitFor()
  await command.scrollIntoViewIfNeeded()
  await command.click()
  const output = list.locator('.thread-tool-output-text')
  await output.waitFor()
  const jumpToLatest = page.locator('.jump-to-latest-button')
  await jumpToLatest.waitFor({ state: 'visible' })
  await jumpToLatest.click()
  // The output is visible before the disclosure finishes growing. A following
  // transcript still moves on resize, independent of the nested wheel below.
  await page.waitForFunction(() => {
    const list = document.querySelector('.conversation-list')
    return list?.dataset.following === 'true'
      && !list.querySelector('.command-execution-output-wrap .transcript-disclosure-enter-active')
      && Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 1
  })
  await output.evaluate(element => { element.scrollTop = 500 })
  await settle()
  const nestedBefore = await output.evaluate(element => ({ inner: element.scrollTop, outer: element.closest('.conversation-list').scrollTop }))
  const outputBounds = await output.boundingBox()
  assert.ok(outputBounds)
  await page.mouse.move(outputBounds.x + outputBounds.width / 2, outputBounds.y + outputBounds.height / 2)
  await page.mouse.wheel(0, -48)
  await page.waitForFunction(top => document.querySelector('.thread-tool-output-text')?.scrollTop < top, nestedBefore.inner)
  await settle()
  const nestedAfter = await output.evaluate(element => ({ inner: element.scrollTop, outer: element.closest('.conversation-list').scrollTop, following: element.closest('.conversation-list').getAttribute('data-following') }))
  assert.ok(nestedAfter.inner < nestedBefore.inner, 'the real nested wheel moves the command output')
  assert.ok(Math.abs(nestedAfter.outer - nestedBefore.outer) <= 1, 'nested output consumption leaves the outer viewport in place')
  assert.equal(nestedAfter.following, 'true', 'consumed nested gestures do not pause outer following')
  return { markerBefore: before.top, markerAfter: after, displacement: after - before.top, earlierGrowthBefore: beforeEarlierGrowth, earlierGrowthAfter: afterEarlierGrowth, earlierGrowthDisplacement: afterEarlierGrowth - beforeEarlierGrowth, gapAfterExplicitJumpAndNewOutput: gap, shortListFirstResponseFollows: true, earlyAway, nestedBefore, nestedAfter }
}
