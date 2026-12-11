# Contributing to SoleraCapture

Thanks for your interest in contributing. SoleraCapture is part of the
[Solera Linux](https://soleralinux.org) project.

## Ways to contribute

- **Report a bug** or **request a feature** — open an issue.
- **Submit a fix or improvement** — open a pull request against `main`.

## Building and testing

```bash
./scripts/build.sh             # typecheck + bundle
./scripts/test.sh              # self checks
./tests/shell/run.sh           # extension in a headless GNOME Shell
```

Test your change before opening a PR. For anything touching the GNOME Shell
extension, install it locally (`./scripts/build.sh --install`) and exercise it
in a real session (log out/in on Wayland after a first install).

## Pull request process

1. Fork the repository and branch from `main`.
2. Keep changes focused — one logical change per PR.
3. Match the surrounding code style (see `AGENTS.md` for the GNOME Shell 51 /
   GJS 1.90 conventions used in this codebase, if present in your checkout).
4. Describe what changed, why, and how you tested it.

## License

By contributing, you agree that your contributions are licensed under the
[GPL-3.0-or-later](LICENSE), the same license as the project.
