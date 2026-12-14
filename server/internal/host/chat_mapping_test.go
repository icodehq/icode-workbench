package host

import "testing"

func TestTurnAttachmentsParsesLegacyAndRefs(t *testing.T) {
	names, refs := turnAttachments(`["legacy.png"]`)
	if len(names) != 1 || names[0] != "legacy.png" || len(refs) != 0 {
		t.Fatalf("legacy = %v %+v", names, refs)
	}
	names, refs = turnAttachments(`[{"attachmentId":"att_1","name":"shot.png","mime":"image/png","size":8}]`)
	if len(names) != 1 || names[0] != "shot.png" || len(refs) != 1 ||
		refs[0].AttachmentID != "att_1" || refs[0].Name != "shot.png" ||
		refs[0].Mime != "image/png" || refs[0].Size != 8 {
		t.Fatalf("refs = %v %+v", names, refs)
	}
	if names, refs = turnAttachments("not-json"); names != nil || refs != nil {
		t.Fatalf("bad json = %v %+v", names, refs)
	}
}
