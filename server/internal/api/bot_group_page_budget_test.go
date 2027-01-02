package api

import (
	"strings"
	"testing"
)

func TestTrimGroupPostPageToBudget(t *testing.T) {
	makePosts := func(count int, payload string) []BotGroupPostSnapshot {
		out := make([]BotGroupPostSnapshot, 0, count)
		for index := 1; index <= count; index++ {
			out = append(out, BotGroupPostSnapshot{
				ID: "gpost", GroupID: "grp_1", Seq: int64(index), Text: payload,
				Attachments: []BotGroupAttachmentSnapshot{},
				Turns:       []BotGroupTurnSnapshot{},
				Receipts:    []BotGroupReceiptSnapshot{},
			})
		}
		return out
	}

	posts := makePosts(4, "small")
	total := groupJSONBytes(posts)
	kept, trimmed := trimGroupPostPageToBudget(posts, total)
	if trimmed || len(kept) != 4 {
		t.Fatalf("exact budget = %d posts trimmed=%v, want all 4", len(kept), trimmed)
	}

	twoBytes := groupJSONBytes(posts[2:]) // the two newest posts as one page
	kept, trimmed = trimGroupPostPageToBudget(posts, twoBytes)
	if !trimmed || len(kept) != 2 || kept[0].Seq != 3 || kept[1].Seq != 4 {
		t.Fatalf("two-post budget = %+v trimmed=%v", kept, trimmed)
	}

	big := makePosts(2, strings.Repeat("字", 400_000))
	kept, trimmed = trimGroupPostPageToBudget(big, groupPageByteBudget)
	if !trimmed || len(kept) != 1 || kept[0].Seq != 2 {
		t.Fatalf("oversize newest = %d posts trimmed=%v", len(kept), trimmed)
	}

	kept, trimmed = trimGroupPostPageToBudget(nil, groupPageByteBudget)
	if trimmed || len(kept) != 0 {
		t.Fatalf("empty page = %d posts trimmed=%v", len(kept), trimmed)
	}
}
