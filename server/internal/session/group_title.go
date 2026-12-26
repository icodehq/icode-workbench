package session

import "strings"

const groupSeatTitleSeparator = " — "

// groupRoomNameFromTitle recovers the room name from a seat session title like
// "Release room — Nova". Titles without the separator fall back to the title.
func groupRoomNameFromTitle(title, botID string) string {
	title = strings.TrimSpace(title)
	if title == "" {
		return ""
	}
	if botID != "" {
		suffix := groupSeatTitleSeparator + botID
		if strings.HasSuffix(title, suffix) {
			return strings.TrimSpace(strings.TrimSuffix(title, suffix))
		}
	}
	if index := strings.LastIndex(title, groupSeatTitleSeparator); index > 0 {
		return strings.TrimSpace(title[:index])
	}
	return title
}
