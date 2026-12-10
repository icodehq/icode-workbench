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
