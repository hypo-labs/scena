# Scena documentation

Visit the [public documentation](https://scena.marcos.id/docs/) for installation and day-to-day use. This index covers the source guides and contributor references.

| Document | What it covers |
| --- | --- |
| [Installation and updates](misc/howto-install.md) | Binary and skill installation, destinations, requirements, and Linux archives. |
| [Start your first review](misc/howto-start.md) | Agent prompts, wizard choices, and headless commands for local, shared, and hosted reviews. |
| [Local review guide](misc/howto-local-review.md) | Profiles, artifact constraints, thread references, and portability checks. |
| [Canvas guide](misc/howto-canvas.md) | Compare HTML artifacts, draw on previews and share a board with people and agents. |
| [Brand a Scena instance](misc/howto-brand.md) | Instance and organization brands, PNG marks, action colors, and startup validation. |
| [Deploy Scena](misc/howto-self-host.md) | Choose a host, generate configuration, and check the deployment. |
| [Hosted review guide](misc/howto-hosted-review.md) | Private-IP setup, two ports, persistent storage, and remote publishing. |
| [Authenticated hosting](misc/howto-authenticated-hosting.md) | Compose, HTTPS, Google and generic OIDC, bootstrap, access, and recovery. |
| [Host Scena with PostgreSQL](misc/howto-postgres.md) | A replaceable Docker or Kubernetes deployment and PostgreSQL recovery. |
| [Store hosted artifact bytes](misc/howto-artifact-storage.md) | Database, filesystem, and S3 storage for hosted HTML and PNGs. |
| [Server security and recovery](misc/howto-harden.md) | Check access, protect secrets, back up and restore a private or authenticated server. |
| [Hosted login QA](misc/howto-test-hosted-login.md) | Test OIDC, access, and migration in a disposable instance. |
| [Development and QA](misc/howto-develop-and-test.md) | Checkout skills, browser smoke tests, Rust tests, and QA cleanup. |
| [Site development and deployment](misc/howto-site.md) | Run the Astro site locally, verify a build, and trace Cloudflare deployments. |
| [Product vision](product/vision.md) | Local review, tunnel invites, and publishing to an instance you run. |
| [Backlog](../BACKLOG.md) | Planned work and follow-ups. |
| [Artifact authoring](product/artifact-authoring.md) | The two starters, what authors can change, and what the Scena skill teaches. |
| [Brandbook](brand/readme.md) · [Interactive brandbook](brand/brandbook.html) | Approved artwork, light and dark variants, and usage guidance. |
| [Review interface](product/review-ui.md) | Margin, theme preferences, Inspect, Inbox, and pins. |
| [Canvas editing benchmark](product/canvas-parity.md) | Excalidraw research, responsive command design, and acceptance criteria. |
| [Canvas presentation research](product/canvas-presentation-benchmark.md) | Presentation and prototype playback benchmark, feature priorities, and graph navigation decisions. |
| [Architecture](architecture/readme.md) | The stack, preview boundary, comment anchors, and the three deployment modes. |
| [Architecture decisions](architecture/adr/readme.md) | Decisions and the reasoning behind them. |
| [White-label RFC](architecture/rfc/0004-white-label.md) | Instance branding, organization selection and opt-in artifact colors. |
| [Portable hosting RFC](architecture/rfc/0003-portable-hosting.md) | Deployment contract and acceptance checks for one authenticated server. |
| [Hosted security RFC](architecture/rfc/0002-hosted-security.md) | Historical implementation contract for authenticated hosting. |
