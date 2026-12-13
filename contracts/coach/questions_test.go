package coach

import (
	"strconv"
	"strings"
	"testing"
)

func TestBilingualCatalog(t *testing.T) {
	if len(questions) != 100 || Name("zh") == "" || Name("en") == "" {
		t.Fatal("incomplete coach catalog")
	}
	for id := range questions {
		if _, err := strconv.Atoi(id); err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(FirstQuestion(id, "zh"), "？") || !strings.HasSuffix(FirstQuestion(id, "en"), "?") {
			t.Fatal("missing question", id)
		}
	}
	if FirstQuestion("0062", "en") != FirstQuestion("62", "en") || FirstQuestion("bad", "zh") != "" {
		t.Fatal("invalid id normalization")
	}
}
