# Artifacts

An artifact is the HTML your reader opens to read a proposal, explore a diagram, or try a prototype. Scena can open a file you already have or one your agent creates for the review.

## Choose a starting point

- Use the **document** starter for an RFC, incident write-up, or decision brief. It includes a readable text column and print styles.
- Use the **interactive** starter for a simulation, walkthrough, or clickable prototype. It includes local controls and a script that connects them to visible results.
- Start from an existing HTML file when it already fits the reader's task.

For a skill installed with `install.sh --with-skill`, copy a starter into the project before editing it.

```sh
cp "$HOME/.agents/skills/scena/assets/document/index.html" ./proposal.html
scena open ./proposal.html
```

For the interactive starter, change `document` in the source path to `interactive`. You can also ask your [agent](/docs/agents/) to copy the starter into a path you choose.

## Give important targets stable IDs

Readers can comment on ordinary elements or select text. An authored anchor helps Scena find an important target again after an edit.

```html
<h2 id="rollback-plan" data-scena-anchor>Rollback plan</h2>
```

Use a unique ID within the artifact. Keep it when the same target moves or its wording changes. Give a replacement target a new ID.

## Send a form response

Use a button to pass field values to Scena. The review shell shows the
destination and answers for confirmation. The same file still works offline.

```html
<label for="priority">Rollout priority</label>
<input id="priority" value="Recovery">
<button id="send" type="button">Review response</button>
<p id="status" role="status"></p>
<pre id="copy" hidden></pre>
<script>
  const send = document.querySelector('#send')
  const copy = document.querySelector('#copy')
  const status = document.querySelector('#status')
  send.addEventListener('click', async () => {
    if (send.getAttribute('aria-disabled') === 'true') return
    const priority = document.querySelector('#priority').value
    send.setAttribute('aria-disabled', 'true')
    copy.hidden = true
    status.textContent = ''
    try {
      const result = await window.scena?.submit?.({
        formId: 'rollout',
        values: { priority }
      })
      if (result?.status === 'queued') {
        status.textContent = 'Response saved.'
      } else if (result?.status === 'cancelled') {
        status.textContent = 'You can edit your answer.'
      } else {
        status.textContent = result?.status === 'unknown'
          ? 'Check the queue before sending again.'
          : 'Copy your answer below.'
        copy.textContent = 'Rollout priority: ' + priority
        copy.hidden = false
      }
    } finally {
      send.removeAttribute('aria-disabled')
    }
  })
</script>
```

Use Scena v0.11.0 or later for the local workflow. See the
[submission guide](/docs/delivery/#receive-form-submissions-from-a-local-review)
for other destinations, field limits, and queue commands.

## Check the result

[Compare phone and desktop widths on a canvas](/docs/canvas/). Try the main interaction with the keyboard and check that each control gives visible feedback. Then [test a copy offline](/docs/portability/) before you send it.
