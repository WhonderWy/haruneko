# make [-n] [FORCE=1] [all|web|electron|nw]
# make [UPDATE=0] electron-dev|electron-prod|nw-dev|nw-prod
SHELL := /bin/bash
.DEFAULT_GOAL := all
STAMPS := .build-stamps
UPDATE ?= 1
APPS := web electron nw
MODES := electron-dev electron-prod nw-dev nw-prod
.PHONY: all $(APPS) $(MODES) update check test clean launch-electron launch-nw force

all: $(APPS)

web_dir := web
electron_dir := app/electron
nw_dir := app/nw
shared := app/src package.json .nvmrc $(wildcard package-lock.json)
desktop := app/tools.mjs app/res/darwin/app.iconset/icon_32x32.png
web_inputs := web/index.html web/static web/res web/svelte.config.js
electron_inputs := $(desktop)
nw_inputs := $(desktop)
web_outputs := index.html sw.js */index.js
electron_outputs := main.js preload.js package.json tray.png node_modules
nw_outputs := app.js package.json tray.png node_modules

# Include filenames as well as timestamps, so deleting or renaming an input
# invalidates its stamp. No temporary files or writes during make -n.
define workspace
$(1): $(STAMPS)/$(1).stamp
$(1)_signature := $$(shell find $(shared) $($(1)_inputs) $(2)/src $(2)/scripts $(2)/package.json $(2)/vite.config.ts $(2)/tsconfig*.json -type f -printf '%p %T@ %s\0' | LC_ALL=C sort -z | cksum | cut -d' ' -f1)
$(1)_missing := $$(foreach file,$($(1)_outputs),$$(if $$(wildcard $(2)/build/$$(file)),,missing))
$(STAMPS)/$(1).stamp: $$(if $$(or $$(filter 1,$$(FORCE)),$$(strip $$($(1)_missing)),$$(filter-out $$(file <$(STAMPS)/$(1).stamp),$$($(1)_signature))),force)
	@mkdir -p $(STAMPS)
	@rm -f $$@
	bash app/workspace.sh npm --workspace $(2) run build
	@echo $$($(1)_signature) > $$@
endef
$(foreach app,$(APPS),$(eval $(call workspace,$(app),$($(app)_dir))))

update:
	git fetch --all
	@git diff --quiet && git diff --cached --quiet || { echo 'Commit or stash tracked changes before rebasing.' >&2; exit 1; }
	git rebase upstream/master

# Re-read dependency lists after a rebase. Local launches never update Git.
$(MODES): $(if $(filter 1,$(UPDATE)),update)
	$(MAKE) web $(firstword $(subst -, ,$@))
	bash app/workspace.sh launch $(subst -, ,$@)

launch-electron launch-nw:
	$(MAKE) UPDATE=0 $(@:launch-%=%-prod)

check test:
	bash app/workspace.sh npm run $@ --workspaces

clean:
	rm -rf $(STAMPS) web/build app/electron/build app/nw/build
