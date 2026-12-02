package harness

import (
	"context"
	"os"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

const probeCaptureBytes = 8 << 10

// probeEvidence is the raw outcome of one bounded probe.
type probeEvidence struct {
	stdout   string
	stderr   string
	exitCode int
	signal   os.Signal
	err      error
}

// prefixCapture keeps the first probeCaptureBytes written. Output beyond the
// cap is discarded while the child continues; RunStream is used instead of Run
// because Run kills a process whose stdout exceeds its budget.
type prefixCapture struct {
	buf []byte
}

func (c *prefixCapture) Write(p []byte) error {
	remaining := probeCaptureBytes - len(c.buf)
	if remaining <= 0 {
		return nil
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	c.buf = append(c.buf, p...)
	return nil
}

func (c *prefixCapture) String() string {
	return string(trimPartialRune(c.buf))
}

// trimPartialRune drops an incomplete trailing UTF-8 sequence left by a
// capture that ended mid-rune.
func trimPartialRune(b []byte) []byte {
	for len(b) > 0 {
		r, size := utf8.DecodeLastRune(b)
		if r != utf8.RuneError || size > 1 {
			return b
		}
		b = b[:len(b)-1]
	}
	return b
}

func (d *Detector) runProbe(ctx context.Context, argv []string) probeEvidence {
	var stdout, stderr prefixCapture
	result, err := d.runner.RunStream(ctx, execx.Request{
		Dir:     d.dir,
		Argv:    append([]string(nil), argv...),
		Env:     map[string]string{"NO_COLOR": "1", "CI": "1"},
		Timeout: d.timeout,
	}, execx.StreamHandlers{
		Stdout: stdout.Write,
		Stderr: stderr.Write,
	})
	return probeEvidence{
		stdout:   stdout.String(),
		stderr:   stderr.String(),
		exitCode: result.ExitCode,
		signal:   result.Signal,
		err:      err,
	}
}
