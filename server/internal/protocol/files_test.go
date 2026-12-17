package protocol

import "testing"

func TestFilePreviewFitsControlBudget(t *testing.T) {
	const max = 4 << 20
	data := make([]byte, max)
	copy(data, []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a})
	result := FilePreviewResult{
		Path:    "image.png",
		DataB64: EncodeBase64(data),
		Size:    int64(len(data)),
	}
	encoded, err := Encode(result)
	if err != nil {
		t.Fatalf("Encode 4 MiB preview: %v", err)
	}
	if len(encoded) > MaxControlBytes {
		t.Fatalf("encoded preview = %d bytes, max control = %d", len(encoded), MaxControlBytes)
	}
	decoded, err := DecodeBase64(result.DataB64, max)
	if err != nil || len(decoded) != max {
		t.Fatalf("DecodeBase64 = %d bytes, %v", len(decoded), err)
	}
	tooLarge := EncodeBase64(make([]byte, max+1))
	if _, err := DecodeBase64(tooLarge, max); err == nil {
		t.Fatal("DecodeBase64 accepted more than max bytes")
	}
}

func TestFileRangeFitsControlBudget(t *testing.T) {
	data := make([]byte, MaxFileRangeBytes)
	copy(data, []byte("%PDF-"))
	result := FileRangeResult{
		Path:    "docs/report.pdf",
		Offset:  0,
		Length:  int64(len(data)),
		Size:    50 << 20,
		EOF:     false,
		DataB64: EncodeBase64(data),
		ETag:    "stat:12345",
	}
	encoded, err := Encode(result)
	if err != nil {
		t.Fatalf("Encode max range: %v", err)
	}
	if len(encoded) > MaxControlBytes {
		t.Fatalf("encoded range = %d bytes, max control = %d", len(encoded), MaxControlBytes)
	}
	decoded, err := DecodeBase64(result.DataB64, MaxFileRangeBytes)
	if err != nil || len(decoded) != MaxFileRangeBytes {
		t.Fatalf("DecodeBase64 = %d bytes, %v", len(decoded), err)
	}
	tooLarge := EncodeBase64(make([]byte, MaxFileRangeBytes+1))
	if _, err := DecodeBase64(tooLarge, MaxFileRangeBytes); err == nil {
		t.Fatal("DecodeBase64 accepted more than MaxFileRangeBytes")
	}
}

func TestFileUploadChunkFitsControlBudget(t *testing.T) {
	data := make([]byte, MaxUploadChunkBytes)
	params := FileUploadChunkParams{
		WorktreeID: "wt_1", UploadID: "up_0123456789abcdef",
		Offset: 1 << 20, Data: EncodeBase64(data),
	}
	encoded, err := Encode(params)
	if err != nil {
		t.Fatalf("Encode upload chunk: %v", err)
	}
	if len(encoded) > MaxControlBytes {
		t.Fatalf("encoded chunk = %d bytes, max control = %d", len(encoded), MaxControlBytes)
	}
	decoded, err := DecodeBase64(params.Data, MaxUploadChunkBytes)
	if err != nil || len(decoded) != MaxUploadChunkBytes {
		t.Fatalf("DecodeBase64 = %d bytes, %v", len(decoded), err)
	}
	if _, err := DecodeBase64(EncodeBase64(make([]byte, MaxUploadChunkBytes+1)), MaxUploadChunkBytes); err == nil {
		t.Fatal("DecodeBase64 accepted more than MaxUploadChunkBytes")
	}
}
