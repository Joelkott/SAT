package remote

import (
	"fmt"
	"testing"
)

func refs(h []LiveBible) []string {
	out := make([]string, len(h))
	for i, b := range h {
		out[i] = b.Reference
	}
	return out
}

func TestPublishBibleHistory(t *testing.T) {
	h, _ := newFakeHub()
	pub := func(ref string) LiveState {
		return h.PublishBible(&LiveBible{Reference: ref, Target: "display", Columns: []LiveBibleColumn{{Abbreviation: "KJV", Text: ref}}})
	}

	s := pub("John 3:16")
	if s.Bible == nil || s.Bible.Reference != "John 3:16" || len(s.BibleHistory) != 0 {
		t.Fatalf("first publish: %+v", s)
	}
	pub("John 3:17")
	s = pub("John 3:18")
	if got := fmt.Sprint(refs(s.BibleHistory)); got != "[John 3:17 John 3:16]" {
		t.Fatalf("history newest first, got %s", got)
	}

	// Re-sending the same passage doesn't duplicate it.
	s = pub("John 3:18")
	if got := fmt.Sprint(refs(s.BibleHistory)); got != "[John 3:17 John 3:16]" {
		t.Fatalf("resend same: %s", got)
	}
	// Showing an earlier passage again lifts it out of the history.
	s = pub("John 3:16")
	if got := fmt.Sprint(refs(s.BibleHistory)); got != "[John 3:18 John 3:17]" {
		t.Fatalf("reshow earlier: %s", got)
	}

	// Clear: nothing on screen, the cleared passage heads the history.
	s = h.PublishBible(nil)
	if s.Bible != nil || refs(s.BibleHistory)[0] != "John 3:16" {
		t.Fatalf("clear: bible=%v history=%v", s.Bible, refs(s.BibleHistory))
	}

	// Capped.
	for i := 0; i < 20; i++ {
		pub(fmt.Sprintf("Psalm %d:1", i+1))
	}
	if s = h.LiveSnapshot(); len(s.BibleHistory) != BibleHistoryMax {
		t.Fatalf("cap: %d", len(s.BibleHistory))
	}

	// Bible publishes must not touch the song's UpdatedAt (restart recovery).
	if s.UpdatedAt != 0 {
		t.Fatalf("UpdatedAt changed by bible publish: %d", s.UpdatedAt)
	}
}

// Snapshots must not share column slices with hub state.
func TestPublishBibleSnapshotIsCopy(t *testing.T) {
	h, _ := newFakeHub()
	s := h.PublishBible(&LiveBible{Reference: "Gen 1:1", Target: "wall", Columns: []LiveBibleColumn{{Text: "a"}}})
	s.Bible.Columns[0].Text = "mutated"
	if h.LiveSnapshot().Bible.Columns[0].Text != "a" {
		t.Fatal("snapshot aliases hub state")
	}
}

func TestPublishBibleHTTP(t *testing.T) {
	app, _ := newHTTPTestApp()
	media := reqOpts{role: "media"}
	long := make([]rune, 1000)
	for i := range long {
		long[i] = 'a'
	}

	if r, _ := doReq(t, app, "POST", "/api/live/bible", map[string]any{"reference": "John 3:16", "target": "display"}, reqOpts{role: "guest"}); r.StatusCode != 403 {
		t.Fatalf("guest publish: %d", r.StatusCode)
	}
	if r, _ := doReq(t, app, "POST", "/api/live/bible", map[string]any{"reference": "John 3:16", "target": "projector"}, media); r.StatusCode != 400 {
		t.Fatalf("bad target: %d", r.StatusCode)
	}
	if r, _ := doReq(t, app, "POST", "/api/live/bible", map[string]any{"target": "wall"}, media); r.StatusCode != 400 {
		t.Fatalf("missing reference: %d", r.StatusCode)
	}

	r, out := doReq(t, app, "POST", "/api/live/bible", map[string]any{
		"reference": "John 3:16", "target": "wall",
		"columns": []map[string]string{{"abbreviation": "KJV", "reference": "John 3:16", "text": string(long)}},
	}, media)
	if r.StatusCode != 200 {
		t.Fatalf("publish: %d %v", r.StatusCode, out)
	}
	bible, _ := out["bible"].(map[string]any)
	cols, _ := bible["columns"].([]any)
	text := cols[0].(map[string]any)["text"].(string)
	if n := len([]rune(text)); n != maxBibleTextRunes {
		t.Fatalf("text not clipped to %d runes: %d", maxBibleTextRunes, n)
	}

	// Phones (any signed-in role, incl. guest) read it from /live/state.
	_, st := doReq(t, app, "GET", "/api/live/state", nil, reqOpts{role: "guest"})
	if b, _ := st["bible"].(map[string]any); b == nil || b["reference"] != "John 3:16" || b["target"] != "wall" {
		t.Fatalf("state bible: %v", st["bible"])
	}

	if r, out := doReq(t, app, "POST", "/api/live/bible", map[string]any{"cleared": true}, media); r.StatusCode != 200 || out["bible"] != nil {
		t.Fatalf("clear: %d %v", r.StatusCode, out["bible"])
	}
}
