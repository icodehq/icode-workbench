package ptyx

// subscriber is one attachment's event queue. The session owns every field
// except the channel reader; publish and closeLocked are called with the
// session lock held, so a send can never race a close.
type subscriber struct {
	clientID string
	events   chan Event
	dropped  int64
	closed   bool
}

func newSubscriber(queue int, clientID string) *subscriber {
	return &subscriber{clientID: clientID, events: make(chan Event, queue)}
}

// publish enqueues one whole chunk without blocking. If a previous chunk was
// dropped, a lag event goes out first so the client never sees data after an
// unannounced gap. If the channel is full, the lag and the data are dropped
// and their sizes accumulate for the next attempt.
func (s *subscriber) publish(data []byte) {
	if s.closed {
		return
	}
	if s.dropped > 0 {
		select {
		case s.events <- Event{Kind: EventLagged, DroppedBytes: s.dropped}:
			s.dropped = 0
		default:
			s.dropped += int64(len(data))
			return
		}
	}
	select {
	case s.events <- Event{Kind: EventData, Data: data}:
	default:
		s.dropped += int64(len(data))
	}
}

// closeLocked delivers a final lag notice when possible, then closes the
// channel. Buffered events remain readable before the receive reports closed.
func (s *subscriber) closeLocked() {
	if s.closed {
		return
	}
	if s.dropped > 0 {
		select {
		case s.events <- Event{Kind: EventLagged, DroppedBytes: s.dropped}:
			s.dropped = 0
		default:
		}
	}
	s.closed = true
	close(s.events)
}
