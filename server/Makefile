GO ?= go
PNPM ?= pnpm

.PHONY: build build-web package-web test test-race vet fmt-check check web-install web-build web-test web-typecheck

# Build both server binaries (placeholder Web UI unless webdist assets exist).
build:
	$(GO) build ./cmd/...

# Install and build the independent Web client into internal/webui/dist.
web-install:
	cd ../web && $(PNPM) install --ignore-workspace --frozen-lockfile

web-build: web-install
	cd ../web && $(PNPM) --ignore-workspace build

web-typecheck: web-install
	cd ../web && $(PNPM) --ignore-workspace typecheck

web-test: web-install
	cd ../web && $(PNPM) --ignore-workspace test

# Build the binaries with the Web bundle embedded.
build-web: web-build
	$(GO) build -tags webdist ./cmd/...

# Build deployable Web bundles into ../dist.
package-web:
	./scripts/package-web.sh

# Unit and integration tests for the host module.
test:
	$(GO) test ./...

# The race detector requires a C toolchain on some platforms; run it where
# CI has one (Linux, macOS).
test-race:
	$(GO) test -race ./...

vet:
	$(GO) vet ./...

fmt-check:
	@files="$$(gofmt -l .)"; if [ -n "$$files" ]; then echo "gofmt required for:"; echo "$$files"; exit 1; fi

check: fmt-check vet test
