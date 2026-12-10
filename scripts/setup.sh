#!/bin/bash
# Project setup script for new developers.
# Usage: bash scripts/setup.sh

set -e

echo "=== Project Setup ==="

# Check prerequisites
command -v git >/dev/null 2>&1 || { echo "ERROR: git is required"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "ERROR: Node.js 24 or later is required"; exit 1; }
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 24 ]; then
    echo "ERROR: Node.js 24 or later is required (found $(node --version))"
    exit 1
fi

# Install dependencies. The only manifest is web/package.json and its lock file is committed,
# so `npm ci` installs exactly the pinned versions.
echo "Installing Node.js dependencies in web/..."
npm --prefix web ci

# Setup environment
if [ -f ".env.example" ] && [ ! -f ".env" ]; then
    echo "Creating .env from .env.example..."
    cp .env.example .env
    echo "The copy runs the web server locally in sample mode; edit it only for another mode"
fi

# Setup Claude Code hooks
if [ -f ".claude/hooks/check-doc-sync.sh" ]; then
    chmod +x .claude/hooks/*.sh
    echo "Claude hooks configured"
fi

# Git hooks. This repository keeps them in .githooks (pre-commit: environment identifier check,
# commit-msg: removes Co-Authored-By lines), so git is pointed at that directory.
# scripts/install-hooks.sh writes into .git/hooks, which git does not read once core.hooksPath is
# set; it is for a clone that does not use .githooks.
if git rev-parse --git-dir >/dev/null 2>&1; then
    git config core.hooksPath .githooks
    echo "Git hooks: core.hooksPath set to .githooks"
fi

echo "=== Setup Complete ==="
echo "Next steps:"
echo "  1. Run the tests: npm --prefix web test"
echo "  2. Read CLAUDE.md for project conventions"
echo "  3. Read docs/onboarding.md for development workflow"
