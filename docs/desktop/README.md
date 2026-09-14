# Desktop Documentation

The Tauri shell owns local process supervision, Admin, native secret prompts,
wallet custody, desktop logging, and release packaging.

## Runtime and Configuration

1. [Tauri build and runtime](01-tauri-build-and-runtime.md)
2. [Runtime registry maintenance](02-runtime-registry-maintenance.md)
3. [Adding a startup recovery task](08-startup-recovery-tasks.md)
4. [Settings manifest process](04-settings-manifest-process.md)
5. [Local runtime trust](07-local-runtime-trust.md), including the
   [trusted writable Userland discovery](trusted-userland/README.md)

## Wallet and Release Security

1. [Wallet keystore and bot unlock](03-wallet-keystore-and-bot-unlock.md)
2. [Linux GPG release signing](05-linux-gpg-release-signing.md)
3. [Release signing runbook](06-release-signing-runbook.md)

Cross-process flows are collected in the [diagram index](../diagrams/README.md).
The [port catalog](../ports/01-port-catalog.md) owns listener assignments.
