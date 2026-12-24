export const faq = [
  [
    "What can I open in Scena?",
    "Open a standalone HTML file up to 5 MiB, or a directory with a standalone index.html. A proposal, an interactive prototype, or a dashboard can all work.",
  ],
  [
    "Does my agent see every comment?",
    "You choose what to send. Give your agent the review ID and a few words from the comment. If your agent watches the review, use Send to agent.",
  ],
  [
    "Do I need a new link after an edit?",
    "No. Local reviews refresh when your agent saves the file. For a hosted review, publish to the same review ID to keep the link and the discussion.",
  ],
  [
    "Can I open the HTML without Scena?",
    "Yes. Open the file directly in your browser. Comments stay in Scena, so share the review link if you want someone to see the discussion.",
  ],
  [
    "Can someone else comment on my review?",
    "Yes. Invite a guest through a Quick Tunnel or publish to a trusted private instance. Guests can open the review in a browser and reply to threads.",
  ],
  [
    "Which systems can run Scena?",
    "Scena provides binaries for Linux and macOS on x86-64 and ARM64.",
  ],
];

export const install = {
  "CLI + skill":
    "curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh | bash -s -- --with-skill",
  "CLI only":
    "curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh | bash",
};
export const stories = {
  proposal: {
    title: "One more train",
    prompt: "Draft a Friday train proposal for hospital staff. Their shift ends at 11 pm, after the last train.",
    comment: "What time should it leave? The walk to Central takes 20 minutes.",
    instruction: "Compare departure times against the walk from the hospital.",
    reply: "I’d pick 11:30 pm. Try the other departures to see how much time riders have.",
    followup: "11:30 works for us. Can we try it for four Fridays?",
  },
  river: {
    title: "The River Returns",
    prompt: "Build an interactive proposal for a riverfront park. Show the restored river and a new footbridge.",
    comment: "Can we simulate different water levels here?",
    instruction: "Update the bridge view using this thread.",
    reply: "Added a water level slider. Try it on the river.",
    followup: "Can we show the walking route too?",
  },
  diagram: {
    title: "How a request travels",
    prompt:
      "Make an interactive diagram that traces a cache miss to the origin.",
    comment: "Can we show what happens on a cache hit too?",
    instruction:
      "Add a cache hit toggle. Show the edge serving the cached response.",
    reply: "Added the toggle. On a hit, the edge responds directly.",
    followup: "I tried both paths. The origin only sees the miss.",
  },
  essay: {
    title: "A quieter city",
    prompt:
      "Write a short essay about how a car-free street sounds at breakfast.",
    comment: "What could you hear? Give me one sound from the street.",
    instruction: "Replace the vague sentence with a sound from the bakery.",
    reply: "I replaced that line with the rattle of the bakery's shutter.",
    followup: "I can hear the shutter now. Keep that line.",
    intro:
      "On the morning of the car-free trial, I took my usual walk past the bakery.",
    before: "The street sounded different that morning.",
    after:
      "Across the street, the baker's metal shutter rattled as she rolled it up.",
    closing:
      "When cars returned at noon, I stood on the same corner and watched her lower the shutter. All I heard was traffic.",
  },
};
