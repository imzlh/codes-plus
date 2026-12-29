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
  return report
}
