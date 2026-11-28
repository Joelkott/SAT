package handlers

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/gofiber/fiber/v2"
	"github.com/yourusername/audience-stage-teleprompter/internal/models"
)

func TestTrimSearchResults(t *testing.T) {
	songs := make([]models.Song, 30)
	for i := range songs {
		songs[i] = models.Song{ID: fmt.Sprint(i), Title: fmt.Sprint("Song ", i), DisplayLyrics: "lyrics", MusicMinistryLyrics: "mm"}
	}
	app := fiber.New()
	app.Get("/s", func(c *fiber.Ctx) error { return c.JSON(trimSearchResults(c, songs)) })
	get := func(q string) []models.Song {
		resp, err := app.Test(httptest.NewRequest("GET", "/s"+q, nil))
		if err != nil {
			t.Fatal(err)
		}
		var out []models.Song
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return out
	}

	if got := get(""); len(got) != 30 || got[0].DisplayLyrics != "lyrics" {
		t.Fatalf("no params must be unchanged: n=%d lyrics=%q", len(got), got[0].DisplayLyrics)
	}
	got := get("?limit=20&lite=1")
	if len(got) != 20 || got[0].DisplayLyrics != "" || got[0].MusicMinistryLyrics != "" || got[0].Title != "Song 0" {
		t.Fatalf("limit+lite: n=%d %+v", len(got), got[0])
	}
	if songs[0].DisplayLyrics != "lyrics" {
		t.Fatal("lite must not modify the caller's slice")
	}
	if got := get("?limit=0"); len(got) != 30 {
		t.Fatalf("limit=0 ignored: %d", len(got))
	}
}
