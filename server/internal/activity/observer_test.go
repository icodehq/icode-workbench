package activity

import "testing"

func observerService(t *testing.T, caps Capabilities) (*Service, *Observer) {
	t.Helper()
	return observerServiceFor(t, "claude", caps)
}

func observerServiceFor(t *testing.T, harnessID string, caps Capabilities) (*Service, *Observer) {
	t.Helper()
	service, err := New(Options{Root: t.TempDir(), ListenAddr: "127.0.0.1:0"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	prepared, err := service.Prepare(Spec{
		SessionID: "ses_observer", IncarnationID: "inc_1", Harness: harnessID,
		Capabilities: caps,
	})
	if err != nil {
		t.Fatal(err)
	}
	return service, prepared.Observer
}

func TestObserverProgramAndProbe(t *testing.T) {
	service, observer := observerService(t, Capabilities{Program: true, Title: true})
	if observer == nil {
		t.Fatal("observer is nil")
	}
	replies := observer.Observe([]byte("\x1b]7501;?\x1b\\"))
	if len(replies) != 1 || string(replies[0]) != ProgramStatusQueryReply {
		t.Fatalf("probe replies = %q", replies)
	}
	observer.Observe([]byte("\x1b]7501;state=blocked:kind=question\x1b\\"))
	got := service.Get("ses_observer")
	if got.State != StateWaiting || got.AttentionKind == nil || *got.AttentionKind != AttentionQuestion {
		t.Fatalf("blocked = %+v", got)
	}
	observer.Observe([]byte("\x1b]7501;state=done\x1b\\"))
	got = service.Get("ses_observer")
	if got.State != StateIdle || got.Outcome == nil || *got.Outcome != OutcomeCompleted {
		t.Fatalf("done = %+v", got)
	}
}

func TestObserverPiCompaction(t *testing.T) {
	service, observer := observerServiceFor(t, "pi", Capabilities{Program: true})
	observer.Observe([]byte("\x1b]7501;state=working:app=pi\x1b\\"))
	observer.Observe([]byte("\x1b]7501;state=working:app=pi:msg=Q29tcGFjdGluZyBjb250ZXh0\x1b\\"))
	if got := service.Get("ses_observer"); got.State != StateWorking || got.Outcome != nil {
		t.Fatalf("compaction working = %+v", got)
	}
	observer.Observe([]byte("\x1b]7501;state=done:app=pi\x1b\\"))
	if got := service.Get("ses_observer"); got.State != StateIdle || got.Outcome != nil || got.Unread {
		t.Fatalf("compaction settle = %+v", got)
	}
}

func TestObserverTitleCorrectionAndCaps(t *testing.T) {
	service, observer := observerService(t, Capabilities{Program: true, Title: true})
	observer.Observe([]byte("\x1b]0;⠋ Build\x07"))
	if got := service.Get("ses_observer"); got.State != StateWorking || got.Source != SourceTitle {
		t.Fatalf("title working = %+v", got)
	}
	observer.Observe([]byte("\x1b]0;ordinary title\x07"))
	if got := service.Get("ses_observer"); got.State != StateIdle || got.Outcome != nil {
		t.Fatalf("title idle correction = %+v", got)
	}

	_, noProgram := observerService(t, Capabilities{Title: true})
	if replies := noProgram.Observe([]byte("\x1b]7501;?\x1b\\")); len(replies) != 0 {
		t.Fatalf("reply without Program capability = %q", replies)
	}
	if observer := newObserver(&Service{}, Spec{}); observer != nil {
		t.Fatal("observer created without capabilities")
	}
}
