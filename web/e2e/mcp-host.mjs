// Exercise the same SDK host bridge as an MCP Apps client. Only the test
// process holds credentials. The sandbox never receives the OAuth grant.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge'

window.display = async ({ tool, args, result }) => {
  const frame = document.querySelector('iframe')
  const bridge = new AppBridge(null, { name: 'Scena QA', version: '1' }, { serverTools: {}, openLinks: {} }, {
    hostContext: { toolInfo: { tool }, theme: 'light', displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'] },
  })
  bridge.oncalltool = params => window.forward(params)
  bridge.oninitialized = async () => {
    await bridge.sendToolInput({ arguments: args })
    await bridge.sendToolResult(result)
  }
  await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow))
  frame.src = 'https://app.test/'
}
