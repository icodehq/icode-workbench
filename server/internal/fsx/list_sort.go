package fsx

import "strings"

func listExtension(name string) string {
	dot := strings.LastIndexByte(name, '.')
	if dot <= 0 || dot == len(name)-1 {
		return ""
	}
	return strings.ToLower(name[dot+1:])
}

func compareListNames(left, right string) int {
	foldedLeft := strings.ToLower(left)
	foldedRight := strings.ToLower(right)
	if foldedLeft != foldedRight {
		return strings.Compare(foldedLeft, foldedRight)
	}
	return strings.Compare(left, right)
}

// compareListEntries mirrors the client's sort-entries comparator so pages
// stay ordered globally: directories first, then the requested order.
func compareListEntries(left, right Entry, order string, descending bool) bool {
	if left.Kind != right.Kind {
		return left.Kind == KindDirectory
	}
	switch order {
	case "modified":
		leftTime, rightTime := left.ModifiedAtMillis, right.ModifiedAtMillis
		if leftTime == nil && rightTime == nil {
			return compareListNames(left.Name, right.Name) < 0
		}
		if leftTime == nil {
			return false
		}
		if rightTime == nil {
			return true
		}
		if *leftTime != *rightTime {
			if descending {
				return *leftTime > *rightTime
			}
			return *leftTime < *rightTime
		}
		return compareListNames(left.Name, right.Name) < 0
	case "type":
		cmp := strings.Compare(listExtension(left.Name), listExtension(right.Name))
		if cmp == 0 {
			cmp = compareListNames(left.Name, right.Name)
		}
		if descending {
			cmp = -cmp
		}
		return cmp < 0
	default:
		cmp := compareListNames(left.Name, right.Name)
		if descending {
			cmp = -cmp
		}
		return cmp < 0
	}
}
