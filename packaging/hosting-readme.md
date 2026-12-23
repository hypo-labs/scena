# Deploy Scena

[Choose how to start your first review](docs/misc/howto-start.md) with the agent, wizard or headless CLI.

The `SCENA_IMAGE` file records the full image reference for this release.

- [Private network](docs/misc/howto-hosted-review.md) uses one IPv4 address and two HTTP ports. Run `scena hosted setup` to generate a dedicated Compose project from `deploy/private/compose.yaml`. Anyone who can connect has full access.
- [Docker Compose](docs/misc/howto-authenticated-hosting.md) uses the files
  in this directory. Start with `.env.example`.
- [Portainer](docs/misc/howto-portainer.md) uses `deploy/portainer/compose.yaml`.
  Set the stack's `SCENA_IMAGE` to the reference in `SCENA_IMAGE`.
- [Fly.io](docs/misc/howto-fly.md) uses both files in `deploy/fly`. They
  already reference the release image.

- [PostgreSQL](docs/misc/howto-postgres.md) supports replaceable containers and Kubernetes.
- [Artifact storage](docs/misc/howto-artifact-storage.md) covers database, filesystem, and S3 bytes.

[Check network access and rehearse recovery](docs/misc/howto-harden.md) before an upgrade.
For an existing v0.16.1 host, follow the [organization membership upgrade procedure](docs/misc/howto-harden.md#upgrade-to-organization-membership).

## Install

Download the CLI archive for your computer from the same
[GitHub release](https://github.com/hypo-labs/scena/releases) as this bundle.
Check both archives against `SHA256SUMS` from that release.
