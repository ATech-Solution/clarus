# Clarus for Claude Code

[Clarus](https://clarus.atech.software) shows your team what its Claude Code agents are working on, in plain words, and brings your answers back to the agents.

This repository holds the Clarus plugin for Claude Code, `clarus-link`.

## Install

In a terminal:

```sh
claude plugin marketplace add ATech-Solution/clarus && claude plugin install clarus-link@clarus --scope user
```

Then start a new Claude Code session and type `/clarus-link:pair` with the code Clarus shows you under **Connect**.

Clarus keeps the plugin up to date by itself.

## What it sends

The plugin sends Clarus what your agents are doing (task names, states, usage) and the records it writes in your repository. It never sends your code. The full list is in Clarus under **Help → What Clarus sends**.

## Licence

MIT. See [LICENSE](LICENSE).

This repository is published from Clarus's own repository at each plugin release. Issues and pull requests are welcome; changes reach the plugin through that repository.
