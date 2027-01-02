package api

import "encoding/json"

const (
	// groupTranscriptPageLimit caps how many posts one room page carries. The
	// page byte budget may shrink it further.
	groupTranscriptPageLimit = 40
	// groupPageByteBudget bounds the serialized posts of one room page so a long
	// room never ships every historical turn in one response.
	groupPageByteBudget   = 1 << 20
	groupItemsRecentLimit = 8
	// File index responses are paginated so a room with unbounded writes cannot
	// grow a single response forever.
	groupFileIndexDefaultLimit = 1000
	groupFileIndexMaxLimit     = 5000
	maxGroupPageRequestLimit   = groupTranscriptPageLimit
)

// trimGroupPostPageToBudget keeps the newest posts whose serialized JSON fits
// within budget bytes (counting one separator byte per post). The newest post
// is always kept, even when it alone exceeds the budget.
func trimGroupPostPageToBudget(posts []BotGroupPostSnapshot, budget int) (kept []BotGroupPostSnapshot, trimmed bool) {
	if len(posts) == 0 {
		return posts, false
	}
	total := 0
	start := len(posts)
	for index := len(posts) - 1; index >= 0; index-- {
		data, err := json.Marshal(posts[index])
		size := len(data) + 1
		if err != nil {
			size = 0
		}
		if start < len(posts) && total+size > budget {
			break
		}
		total += size
		start = index
	}
	return posts[start:], start > 0
}

func groupJSONBytes(value any) int {
	data, err := json.Marshal(value)
	if err != nil {
		return 0
	}
	return len(data)
}
