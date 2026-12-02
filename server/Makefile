GO ?= go

.PHONY: test test-race vet fmt-check check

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
