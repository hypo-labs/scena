# Ten workflows to try with a coding agent

Open [the checkout](02-checkout.html) in Scena. The order button cuts off
the total. Point at it, ask your agent for a fix, then switch delivery
options to check both prices.

Each HTML file includes its fonts, artwork, sample data, and controls.
Download a file and open it in a browser to try it offline. The checkout
never sends an order. All examples use fictional data.

## Make your first change

[Install Scena](https://scena.hypolabs.co/docs/install/) and its skill.
From the repository root, copy the examples to a scratch directory so your
agent can edit them without changing the originals.

```sh
work=$(mktemp -d)
cp examples/workflows/*.html examples/workflows/01-sketch.json "$work/"
cd "$work"
scena open 02-checkout.html --local
```

Start your agent in the scratch directory. Choose **Comment** in the review,
select the button, and post the request from workflow 2. Ask the agent to
read the thread in the local review and edit the same file. Scena refreshes
the preview when the agent saves. Check the result before resolving the thread.

For the other examples, replace the filename in `scena open`. The quoted
requests are prompts you can adapt. The sample files give you a working
version to compare with the agent's output.

## 1. Turn a sketch into an energy dashboard

Run `scena canvas new "Cedar House" --local`. Sketch a total above seven bars
and two buttons. Select the drawing and attach a comment. Give your agent
the canvas ID and ask it to read the comment and inspect the selection.

> Build a home energy dashboard in a new HTML file. Use the sketch for the
> layout. Show 9, 14, 11, 18, 13, 24, and 15 kWh for June 22–28. Add a month
> view with sample data. Put the working page beside the sketch.

In [Cedar House](01-energy.html), switch between **Week** and **Month**.
The week uses 104 kWh and costs $20.80 at $0.20 per kWh.

To replay the demo with the [prepared sketch](01-sketch.json), run these
commands in the scratch directory with `jq` installed. The patch expects a
new, empty canvas. The last command opens both versions side by side.

```sh
canvas=$(scena canvas new "Cedar House" --local --agent | jq -r .id)
scena canvas apply "$canvas" 01-sketch.json --local
scena canvas add "$canvas" 01-energy.html --local --x 724 --y -34 --width 760 --height 614 --agent
scena canvas open "$canvas" --local
```

## 2. Fix a clipped order button

The [checkout](02-checkout.html) intentionally limits the button to 156 pixels.
Select the clipped price in the preview.

> Make this button span the checkout column. Keep the full price visible
> with both shipping options. Leave the price calculation alone.

Try **Express** and **Standard**. The button should show $258.00 and $240.00.

## 3. Hand work from one agent to another

Use [Review activity](03-activity.html) as a starting point. Ask OpenCode for
the first change. Then open Codex in the same directory and give it the review ID.

> OpenCode, add a total for the selected status above the chart. Keep each
> discussion clickable.

> Codex, check the updated page at 360 pixels wide. Keep all three filters
> visible and make sure the chart fits. Preserve the total and the dialog.

Select **Resolved** and open a discussion. The total should be 28.
For a second exercise, open [Server health](03-servers.html) and ask one
agent to add a latency threshold. Ask another to verify that **Critical only**
shows just api-west at a threshold of 500 ms.

## 4. Compare three interactive posters

Open [Sunset](04-festival.html), [Wave](04-festival-b.html), and
[Bloom](04-festival-c.html) as local reviews. Run
`scena canvas new "Low Tide" --local`. Use **Add artifact** to place the three
reviews side by side. Try **Sunday** in each preview, then use **Comment area**
to mark the posters together.

> Create a fourth poster using the hills from Sunset, the headline from
> Wave, and the colors from Bloom. Keep both day buttons working. Add the
> new HTML file to this canvas without replacing the originals.

All four posters should list Kindling Club first on Sunday.

## 5. Revise an itinerary from your phone

Open [Lisbon](05-travel.html) on your computer. Follow the
[private sharing guide](https://scena.hypolabs.co/docs/sharing/) to give
your own phone write access. Keep the author URL private. On the phone,
tap **Review**, choose **Comment**, and select the tram ride.

> Add coffee at 9 and move the tram to 10:30.

Ask the agent on the computer to apply the comment. Check off the new stop
on the phone. The itinerary should now count five stops.

## 6. Follow a comment through a layout change

Open [Search across collections](06-architecture.html). Comment on the
paragraph under **Freshness**. Leave the thread open.

> Move the Freshness section above the cache experiment. Keep the original
> text, element IDs, and review anchors.

Check the comment's location after the move. If Scena cannot identify a
unique match, inspect the saved context before reattaching the comment.

## 7. Trace a payment through a queue

Sketch a checkout, an API, a ledger, a queue, a worker, and a receipt on a
new canvas. Select the drawing and ask your agent to inspect it.

> Turn this diagram into an interactive HTML walkthrough. Highlight the
> current step, explain what happens, and let me restart the order.

Compare the result with [Follow a payment](07-payments.html). Choose
**Next step** five times. The ledger should record the payment before the
worker prepares the receipt.

## 8. Present a live load-balancing experiment

Use [One busy server](08-load-balancer.html), [Share the traffic](08-balance.html),
and [One host goes offline](08-failover.html) as three connected previews.
Run this from the scratch directory with `jq` installed.

```sh
canvas=$(scena canvas new "Traffic lab" --local --agent | jq -r .id)
place_traffic_screen() {
  scena canvas add "$canvas" "$1" --local --x "$2" --y 0 \
    --width 820 --height 680 --agent | jq -r .object_id
}
first=$(place_traffic_screen 08-load-balancer.html 0)
second=$(place_traffic_screen 08-balance.html 900)
third=$(place_traffic_screen 08-failover.html 1800)
scena canvas connect "$canvas" "$first" "$second" --local >/dev/null
scena canvas connect "$canvas" "$second" "$third" --local >/dev/null
scena canvas open "$canvas" --local
```

Select the first preview and choose **Present**. Move the slider to 240
requests per second on each screen. With three hosts, each handles 80.
With one offline, 40 requests per second exceed capacity.

> Add a fourth screen where host B recovers. Connect it after the outage
> and keep the capacity at 100 requests per second per host.

## 9. Transfer a proposal and its discussion

Open [Saturday hours](09-proposal.html). Comment on **Decision for the team**.

> Compare two volunteers with three. Add the extra seats and total volunteer
> hours to the decision paragraph.

At three volunteers, the room seats 15 and the four sessions take 24
volunteer hours. Finish any pending agent requests. To continue on a server
you control, check the destination and audience, then use **Preview options**
and **Transfer review**. Check the discussion in the hosted review. The
[transfer guide](https://scena.hypolabs.co/docs/publishing/) covers the
read-only local history. Skip the transfer to keep everything local.

## 10. Keep the simulation after closing Scena

Open [Three planetary years](10-orbits.html), press **Play**, and change
the simulation speed.

> Add a button that advances the simulation by 365 days while paused.
> Keep the entire simulation in this HTML file.

Close the review. Open the edited file directly in a browser with the
network off. Earth should return to the same position after one step.
Scena keeps review threads separately from the HTML.
