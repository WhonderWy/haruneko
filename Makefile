# Smart rebuilds: a workspace is rebuilt only when a file it depends on is
# newer than its stamp. Stamps live in .build-stamps/ (outside the build
# output directories, which vite empties on every build).
# Usage: make [all|web|electron|nw|check|test|clean|launch-electron|launch-nw]
#        make FORCE=1 web   # force a rebuild
#        make -n all        # dry run

SHELL := /bin/sh
STAMPS := .build-stamps
FORCE ?=

SHARED_SOURCES := $(shell find app/src -type f 2>/dev/null)
WEB_SOURCES := $(shell find web/src web/scripts -type f 2>/dev/null) web/package.json web/vite.config.ts web/tsconfig.json $(SHARED_SOURCES)
ELECTRON_SOURCES := $(shell find app/electron/src -type f 2>/dev/null) app/electron/package.json app/electron/vite.config.ts app/electron/tsconfig.json $(SHARED_SOURCES) app/tools.mjs
NW_SOURCES := $(shell find app/nw/src -type f 2>/dev/null) app/nw/package.json app/nw/vite.config.ts app/nw/tsconfig.json $(SHARED_SOURCES) app/tools.mjs

.PHONY: all check test clean launch-electron launch-nw force

all: web electron nw

web: $(STAMPS)/web.stamp
$(STAMPS)/web.stamp: $(WEB_SOURCES)
	@mkdir -p $(STAMPS)
	@if [ -n "$(FORCE)" ]; then echo "=== Forcing web build ==="; fi
	cd web && npm run build
	@touch $@

electron: $(STAMPS)/electron.stamp
$(STAMPS)/electron.stamp: $(ELECTRON_SOURCES)
	@mkdir -p $(STAMPS)
	@if [ -n "$(FORCE)" ]; then echo "=== Forcing electron build ==="; fi
	cd app/electron && npm run build
	@touch $@

nw: $(STAMPS)/nw.stamp
$(STAMPS)/nw.stamp: $(NW_SOURCES)
	@mkdir -p $(STAMPS)
	@if [ -n "$(FORCE)" ]; then echo "=== Forcing nw build ==="; fi
	cd app/nw && npm run build
	@touch $@

check:
	npm run check --workspaces

test:
	npm run test --workspaces

launch-electron: electron
	cd app/electron && npm run launch:prod

launch-nw: nw
	cd app/nw && npm run launch:prod

clean:
	rm -rf $(STAMPS) web/build app/electron/build app/nw/build
