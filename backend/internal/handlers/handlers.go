package handlers

import (
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"strings"

	"github.com/gofiber/fiber/v2"
	"github.com/yourusername/audience-stage-teleprompter/internal/backup"
	"github.com/yourusername/audience-stage-teleprompter/internal/database"
	"github.com/yourusername/audience-stage-teleprompter/internal/models"
	"github.com/yourusername/audience-stage-teleprompter/internal/propresenter"
	"github.com/yourusername/audience-stage-teleprompter/internal/typesense"
)

type Handler struct {
	db            *database.DB
	ts            *typesense.Client
	backupManager *backup.Manager
	propresenter  *propresenter.Client
	skipTypesense bool
	onQueueChange func()
}

// SetQueueChangeHook registers a callback run after every successful queue
// write, so other devices (phones, other control windows) refresh their queue.
func (h *Handler) SetQueueChangeHook(fn func()) { h.onQueueChange = fn }

func (h *Handler) notifyQueueChange() {
	if h.onQueueChange != nil {
		h.onQueueChange()
	}
}

func New(db *database.DB, ts *typesense.Client, backupManager *backup.Manager, pp *propresenter.Client, skipTypesense bool) *Handler {
	return &Handler{
		db:            db,
		ts:            ts,
		backupManager: backupManager,
		propresenter:  pp,
		skipTypesense: skipTypesense,
	}
}

// logEdit writes an audit entry for a song mutation; failures are logged, never fatal.
func (h *Handler) logEdit(c *fiber.Ctx, action string, songID *string, title string, changes map[string]map[string]string) {
	username, _ := c.Locals("username").(string)
	role, _ := c.Locals("role").(string)
	if username == "" {
		username = "unknown"
	}
	if role == "" {
		role = "unknown"
	}
	var raw json.RawMessage
	if len(changes) > 0 {
		if b, err := json.Marshal(changes); err == nil {
			raw = b
		}
	}
	if err := h.db.InsertEditLog(&models.EditLog{
		Username:  username,
		Role:      role,
		Action:    action,
		SongID:    songID,
		SongTitle: title,
		Changes:   raw,
	}); err != nil {
		log.Printf("Error writing edit log: %v", err)
	}
}

// resolvePlaylist returns the ProPresenter playlist UUID and name to sync to,
// looking it up by name (and caching the UUID in settings) when needed.
func (h *Handler) resolvePlaylist(preferredName string) (uuid string, name string, err error) {
	settings, err := h.db.GetSettings()
	if err != nil {
		return "", "", fmt.Errorf("failed to retrieve settings: %w", err)
	}
	uuid = settings.ProPresenterPlaylistUUID
	if uuid == "" || uuid == "00000000-0000-0000-0000-000000000000" {
		uuid = settings.LivePlaylistUUID
	}
	name = preferredName
	if name == "" {
		name = settings.ProPresenterPlaylist
		if name == "" {
			name = "Live Queue"
		}
	}
	if uuid == "" || uuid == "00000000-0000-0000-0000-000000000000" {
		playlists, listErr := h.propresenter.GetPlaylists()
		if listErr != nil {
			return "", name, fmt.Errorf("could not list ProPresenter playlists: %w", listErr)
		}
		for _, pl := range playlists {
			if strings.EqualFold(pl.ID.Name, name) {
				uuid = pl.ID.UUID
				updates := models.UpdateSettingsRequest{ProPresenterPlaylistUUID: &pl.ID.UUID}
				h.db.UpdateSettings(&updates)
				break
			}
		}
	}
	if uuid == "" || uuid == "00000000-0000-0000-0000-000000000000" {
		return "", name, fmt.Errorf("playlist %q not found in ProPresenter", name)
	}
	return uuid, name, nil
}

// ReconcileProPresenterQueue makes sure every queued song is present in the
// ProPresenter live playlist, without disturbing anything already in it.
// Used when sync is re-enabled after being off, and as a manual "verify" action.
// POST /api/propresenter/reconcile
func (h *Handler) ReconcileProPresenterQueue(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(400).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}
	if !h.propresenter.IsConnected() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter is not reachable"})
	}

	queue, err := h.db.GetQueue()
	if err != nil {
		log.Printf("Error reading queue for reconcile: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to read the queue"})
	}

	playlistUUID, playlistName, err := h.resolvePlaylist("")
	if err != nil {
		return c.Status(503).JSON(fiber.Map{"error": err.Error(), "playlist": playlistName})
	}

	// Queue order is the order they should appear in.
	wanted := make([]string, 0, len(queue))
	missingUUID := []string{}
	titleOf := map[string]string{}
	for _, item := range queue {
		if item.Song == nil || item.Song.ProUUID == nil || *item.Song.ProUUID == "" {
			title := item.SongID
			if item.Song != nil {
				title = item.Song.Title
			}
			missingUUID = append(missingUUID, title)
			continue
		}
		u := *item.Song.ProUUID
		wanted = append(wanted, u)
		titleOf[strings.ToLower(u)] = item.Song.Title
	}

	added, err := h.propresenter.EnsureInPlaylist(playlistUUID, wanted)
	if err != nil {
		log.Printf("Error reconciling ProPresenter playlist: %v", err)
		return c.Status(503).JSON(fiber.Map{
			"error":    "Failed to update the ProPresenter playlist",
			"message":  err.Error(),
			"playlist": playlistName,
		})
	}

	addedTitles := make([]string, 0, len(added))
	for _, u := range added {
		if t, ok := titleOf[strings.ToLower(u)]; ok {
			addedTitles = append(addedTitles, t)
		} else {
			addedTitles = append(addedTitles, u)
		}
	}

	return c.JSON(fiber.Map{
		"playlist":            playlistName,
		"queue_songs":         len(queue),
		"added":               addedTitles,
		"already_present":     len(wanted) - len(added),
		"skipped_no_pro_uuid": missingUUID,
	})
}

// GetEditLogs returns recent audit entries (admin only, mounted under /admin).
func (h *Handler) GetEditLogs(c *fiber.Ctx) error {
	logs, err := h.db.GetEditLogs(c.QueryInt("limit", 200))
	if err != nil {
		log.Printf("Error getting edit logs: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve edit logs"})
	}
	return c.JSON(logs)
}

// CreateSong creates a new song
func (h *Handler) CreateSong(c *fiber.Ctx) error {
	var req models.CreateSongRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	// Validation. Library is a legacy field — the UI only exposes language, so
	// default library to the language when not provided.
	if req.Title == "" || req.DisplayLyrics == "" || req.Language == "" {
		return c.Status(400).JSON(fiber.Map{"error": "Title, display lyrics, and language are required"})
	}
	if req.Library == "" {
		req.Library = req.Language
	}

	// Create in database
	song, err := h.db.CreateSong(&req)
	if err != nil {
		log.Printf("Error creating song: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to create song"})
	}

	h.logEdit(c, "create", &song.ID, song.Title, nil)

	// Index in Typesense (skip if skipTypesense is enabled or Typesense is disabled)
	if !h.skipTypesense && h.ts != nil {
		if err := h.ts.IndexSong(song); err != nil {
			log.Printf("Error indexing song in Typesense: %v", err)
			// Don't fail the request, just log the error
		}
	}

	// Check backup threshold (async - don't block response)
	go func() {
		count, _ := h.db.GetEditCount()
		if err := h.backupManager.CheckEditThreshold(count); err != nil {
			log.Printf("Error checking backup threshold: %v", err)
		}
	}()

	return c.Status(201).JSON(song)
}

// GetSong retrieves a song by ID
func (h *Handler) GetSong(c *fiber.Ctx) error {
	id := c.Params("id")
	if id == "" {
		return c.Status(400).JSON(fiber.Map{"error": "ID is required"})
	}

	song, err := h.db.GetSong(id)
	if err != nil {
		return c.Status(404).JSON(fiber.Map{"error": "Song not found"})
	}

	return c.JSON(song)
}

// GetAllSongs retrieves all songs
func (h *Handler) GetAllSongs(c *fiber.Ctx) error {
	songs, err := h.db.GetAllSongs()
	if err != nil {
		log.Printf("Error getting songs: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve songs"})
	}

	return c.JSON(songs)
}

// GetSongIndex lists every song without lyrics (phone songbook).
// GET /api/songs/index
func (h *Handler) GetSongIndex(c *fiber.Ctx) error {
	songs, err := h.db.GetSongIndex()
	if err != nil {
		log.Printf("Error getting song index: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve songs"})
	}
	return c.JSON(songs)
}

// UpdateSong updates an existing song
func (h *Handler) UpdateSong(c *fiber.Ctx) error {
	id := c.Params("id")
	if id == "" {
		return c.Status(400).JSON(fiber.Map{"error": "ID is required"})
	}

	var req models.UpdateSongRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	// Snapshot the current values so the audit log can record what changed.
	old, _ := h.db.GetSong(id)

	// Update in database
	song, err := h.db.UpdateSong(id, &req)
	if err != nil {
		log.Printf("Error updating song: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to update song"})
	}

	if old != nil {
		changes := map[string]map[string]string{}
		diff := func(field, oldV, newV string) {
			if oldV != newV {
				changes[field] = map[string]string{"old": oldV, "new": newV}
			}
		}
		if req.Title != nil {
			diff("title", old.Title, *req.Title)
		}
		if req.Library != nil {
			diff("library", old.Library, *req.Library)
		}
		if req.Language != nil {
			diff("language", old.Language, *req.Language)
		}
		if req.DisplayLyrics != nil {
			diff("display_lyrics", old.DisplayLyrics, *req.DisplayLyrics)
		}
		if req.MusicMinistryLyrics != nil {
			diff("music_ministry_lyrics", old.MusicMinistryLyrics, *req.MusicMinistryLyrics)
		}
		if req.Artist != nil {
			oldArtist := ""
			if old.Artist != nil {
				oldArtist = *old.Artist
			}
			diff("artist", oldArtist, *req.Artist)
		}
		if len(changes) > 0 {
			h.logEdit(c, "update", &song.ID, song.Title, changes)
		}
	}

	// Update in Typesense (skip if unavailable)
	if !h.skipTypesense && h.ts != nil {
		if err := h.ts.IndexSong(song); err != nil {
			log.Printf("Error updating song in Typesense: %v", err)
		}
	}

	// Check backup threshold (async - don't block response)
	go func() {
		count, _ := h.db.GetEditCount()
		if err := h.backupManager.CheckEditThreshold(count); err != nil {
			log.Printf("Error checking backup threshold: %v", err)
		}
	}()

	return c.JSON(song)
}

// DeleteSong deletes a song
func (h *Handler) DeleteSong(c *fiber.Ctx) error {
	id := c.Params("id")
	if id == "" {
		return c.Status(400).JSON(fiber.Map{"error": "ID is required"})
	}

	// Snapshot the title before the row disappears.
	old, _ := h.db.GetSong(id)

	// Delete from database
	if err := h.db.DeleteSong(id); err != nil {
		return c.Status(404).JSON(fiber.Map{"error": "Song not found"})
	}

	title := id
	if old != nil {
		title = old.Title
	}
	h.logEdit(c, "delete", nil, title, nil)

	// Delete from Typesense (skip if unavailable)
	if !h.skipTypesense && h.ts != nil {
		if err := h.ts.DeleteSong(id); err != nil {
			log.Printf("Error deleting song from Typesense: %v", err)
		}
	}

	return c.JSON(fiber.Map{"message": "Song deleted successfully"})
}

// SearchSongs searches for songs using Typesense
func (h *Handler) SearchSongs(c *fiber.Ctx) error {
	query := c.Query("q")
	if query == "" {
		// Allow empty query; treat as wildcard to enable language-only filtering.
		query = "*"
	}

	// Support multiple languages via comma-separated list (languages=eng,malayalam)
	languagesParam := c.Query("languages", "")
	languages := []string{}
	if languagesParam != "" {
		for _, lang := range strings.Split(languagesParam, ",") {
			if trimmed := strings.TrimSpace(lang); trimmed != "" {
				languages = append(languages, trimmed)
			}
		}
	}
	// Backward compatibility with single 'language' param
	if len(languages) == 0 {
		if single := strings.TrimSpace(c.Query("language", "")); single != "" {
			languages = append(languages, single)
		}
	}

	// If no text query (wildcard) and languages selected, filter from DB directly to guarantee language-only view.
	if len(languages) > 0 {
		q := strings.TrimSpace(query)
		songs, err := h.db.SearchSongs(q, languages)
		if err != nil {
			log.Printf("Error searching songs in DB: %v", err)
			return c.Status(500).JSON(fiber.Map{"error": "Search failed"})
		}

		// Reorder by preference (stable within language)
		songs = reorderByLanguage(songs, languages)

		return c.JSON(typesense.SearchResult{
			Songs:      trimSearchResults(c, songs),
			TotalFound: len(songs),
			SearchTime: 0,
		})
	}

	// Typesense unavailable: fall back to database search so live search keeps working.
	if h.skipTypesense || h.ts == nil {
		q := strings.TrimSpace(query)
		if q == "*" {
			q = ""
		}
		songs, err := h.db.SearchSongs(q, languages)
		if err != nil {
			log.Printf("Error searching songs in DB fallback: %v", err)
			return c.Status(500).JSON(fiber.Map{"error": "Search failed"})
		}
		if len(languages) > 0 {
			songs = reorderByLanguage(songs, languages)
		}
		return c.JSON(typesense.SearchResult{
			Songs:      trimSearchResults(c, songs),
			TotalFound: len(songs),
			SearchTime: 0,
		})
	}

	results, err := h.ts.Search(query, languages)
	if err != nil {
		log.Printf("Error searching songs: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Search failed"})
	}

	// If specific languages are selected, drop others and prioritize selected languages in order.
	if len(languages) > 0 {
		results.Songs = filterToLanguages(results.Songs, languages)
		results.Songs = reorderByLanguage(results.Songs, languages)
	}

	results.Songs = trimSearchResults(c, results.Songs)
	return c.JSON(results)
}

// trimSearchResults applies the optional ?limit=N (1-200) and ?lite=1 (drop
// the lyrics) search params. Phones list titles only, and a short query can
// otherwise match hundreds of songs — megabytes of lyrics over mobile data.
// Without the params the response is unchanged (the laptop uses the lyrics).
func trimSearchResults(c *fiber.Ctx, songs []models.Song) []models.Song {
	if n, err := strconv.Atoi(c.Query("limit")); err == nil && n > 0 {
		if n > 200 {
			n = 200
		}
		if len(songs) > n {
			songs = songs[:n]
		}
	}
	if c.Query("lite") == "1" {
		lite := make([]models.Song, len(songs))
		for i, s := range songs {
			s.DisplayLyrics = ""
			s.MusicMinistryLyrics = ""
			lite[i] = s
		}
		songs = lite
	}
	return songs
}

// filterToLanguages keeps only songs whose Language matches the given preferences (case-insensitive).
func filterToLanguages(songs []models.Song, preferences []string) []models.Song {
	if len(preferences) == 0 || len(songs) == 0 {
		return songs
	}
	allowed := make(map[string]struct{}, len(preferences))
	for _, lang := range preferences {
		lc := strings.ToLower(strings.TrimSpace(lang))
		if lc != "" {
			allowed[lc] = struct{}{}
		}
	}
	filtered := make([]models.Song, 0, len(songs))
	for _, song := range songs {
		if _, ok := allowed[strings.ToLower(strings.TrimSpace(song.Language))]; ok {
			filtered = append(filtered, song)
		}
	}
	return filtered
}

// reorderByLanguage promotes songs whose Language matches the given preference order, preserving relative order within each language group.
func reorderByLanguage(songs []models.Song, preferences []string) []models.Song {
	if len(preferences) == 0 || len(songs) == 0 {
		return songs
	}

	// Normalize preferences to lowercase while preserving order
	prefIndex := make(map[string]int, len(preferences))
	prefList := make([]string, 0, len(preferences))
	for i, lang := range preferences {
		lc := strings.ToLower(strings.TrimSpace(lang))
		if lc == "" {
			continue
		}
		if _, exists := prefIndex[lc]; exists {
			continue
		}
		prefIndex[lc] = i
		prefList = append(prefList, lc)
	}

	if len(prefList) == 0 {
		return songs
	}

	// Buckets per language preference, keeping relative order
	buckets := make(map[string][]models.Song, len(prefList))
	other := make([]models.Song, 0)

	for _, song := range songs {
		lc := strings.ToLower(strings.TrimSpace(song.Language))
		if _, ok := prefIndex[lc]; ok {
			buckets[lc] = append(buckets[lc], song)
		} else {
			other = append(other, song)
		}
	}

	ordered := make([]models.Song, 0, len(songs))
	for _, lc := range prefList {
		ordered = append(ordered, buckets[lc]...)
	}
	ordered = append(ordered, other...)

	return ordered
}

// ReindexAll reindexes all songs from database to Typesense
func (h *Handler) ReindexAll(c *fiber.Ctx) error {
	if h.skipTypesense || h.ts == nil {
		return c.Status(503).JSON(fiber.Map{"error": "Search indexing unavailable: Typesense is not configured or unreachable"})
	}

	songs, err := h.db.GetAllSongs()
	if err != nil {
		log.Printf("Error getting songs for reindex: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve songs"})
	}

	if err := h.ts.ReindexAll(songs); err != nil {
		log.Printf("Error reindexing: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Reindex failed"})
	}

	return c.JSON(fiber.Map{
		"message": "Reindex completed successfully",
		"count":   len(songs),
	})
}

// GetBackups lists all backups
func (h *Handler) GetBackups(c *fiber.Ctx) error {
	backups, err := h.backupManager.ListBackups()
	if err != nil {
		log.Printf("Error listing backups: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to list backups"})
	}

	return c.JSON(backups)
}

// CreateBackup manually triggers a backup
func (h *Handler) CreateBackup(c *fiber.Ctx) error {
	if err := h.backupManager.CreateBackup("manual"); err != nil {
		log.Printf("Error creating backup: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to create backup"})
	}

	return c.JSON(fiber.Map{"message": "Backup created successfully"})
}

// HealthCheck returns server health status
func (h *Handler) HealthCheck(c *fiber.Ctx) error {
	return c.JSON(fiber.Map{
		"status": "healthy",
		"timestamp": fiber.Map{
			"unix": c.Context().Time().Unix(),
		},
	})
}

// ============ ProPresenter Handlers ============

// ProPresenterStatus returns the ProPresenter connection status
func (h *Handler) ProPresenterStatus(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.JSON(fiber.Map{
			"enabled":   false,
			"connected": false,
			"message":   "ProPresenter integration is not configured",
		})
	}

	// Check current connection status
	connected := h.propresenter.IsConnected()

	// If not connected, try a health check
	if !connected {
		err := h.propresenter.Health()
		if err != nil {
			return c.JSON(fiber.Map{
				"enabled":   true,
				"connected": false,
				"message":   err.Error(),
			})
		}
		connected = h.propresenter.IsConnected()
	}

	return c.JSON(fiber.Map{
		"enabled":   true,
		"connected": connected,
		"message": func() string {
			if connected {
				return "ProPresenter is connected"
			}
			return "ProPresenter is not connected"
		}(),
	})
}

// ProPresenterLibrary returns the ProPresenter library items
func (h *Handler) ProPresenterLibrary(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	query := c.Query("q", "")

	var items []propresenter.LibraryItem
	var err error

	if query != "" {
		items, err = h.propresenter.SearchLibrary(query)
	} else {
		items, err = h.propresenter.GetLibrary()
	}

	if err != nil {
		log.Printf("Error fetching ProPresenter library: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": err.Error()})
	}

	return c.JSON(fiber.Map{
		"items": items,
		"count": len(items),
	})
}

// ProPresenterPlaylists returns the ProPresenter playlists
func (h *Handler) ProPresenterPlaylists(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	playlists, err := h.propresenter.GetPlaylists()
	if err != nil {
		log.Printf("Error fetching ProPresenter playlists: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": err.Error()})
	}

	return c.JSON(fiber.Map{
		"playlists": playlists,
		"count":     len(playlists),
	})
}

// ProPresenterSendToQueue sends a song to the ProPresenter playlist using pro_uuid from database
func (h *Handler) ProPresenterSendToQueue(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	var req struct {
		SongID       string `json:"song_id"`
		SongTitle    string `json:"song_title"`
		PlaylistName string `json:"playlist_name"` // optional, uses settings if not provided
		ThemeName    string `json:"theme_name"`    // optional, theme to apply to the song
		Lyrics       string `json:"lyrics"`        // optional, not used anymore
	}

	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	// Get song from database to retrieve pro_uuid
	var song *models.Song
	var err error
	if req.SongID != "" {
		song, err = h.db.GetSong(req.SongID)
		if err != nil {
			return c.Status(404).JSON(fiber.Map{"error": "Song not found"})
		}
	} else if req.SongTitle != "" {
		// Try to find by title
		songs, _ := h.db.GetAllSongs()
		for _, s := range songs {
			if s.Title == req.SongTitle {
				song = &s
				break
			}
		}
		if song == nil {
			return c.Status(404).JSON(fiber.Map{"error": "Song not found"})
		}
	} else {
		return c.Status(400).JSON(fiber.Map{"error": "song_id or song_title is required"})
	}

	// Check if song has pro_uuid
	if song.ProUUID == nil || *song.ProUUID == "" {
		return c.Status(400).JSON(fiber.Map{"error": "Song does not have a ProPresenter UUID (pro_uuid)"})
	}

	// Get playlist UUID from settings
	settings, err := h.db.GetSettings()
	if err != nil {
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve settings"})
	}

	// Use ProPresenter playlist UUID from settings, fallback to live_playlist_uuid
	playlistUUID := settings.ProPresenterPlaylistUUID
	if playlistUUID == "" || playlistUUID == "00000000-0000-0000-0000-000000000000" {
		playlistUUID = settings.LivePlaylistUUID
	}

	playlistName := req.PlaylistName
	if playlistName == "" {
		playlistName = settings.ProPresenterPlaylist
		if playlistName == "" {
			playlistName = "Live Queue"
		}
	}

	// If playlist UUID is default/empty, try to find playlist by name
	if (playlistUUID == "" || playlistUUID == "00000000-0000-0000-0000-000000000000") && playlistName != "" {
		playlists, err := h.propresenter.GetPlaylists()
		if err == nil {
			for _, pl := range playlists {
				if strings.EqualFold(pl.ID.Name, playlistName) {
					playlistUUID = pl.ID.UUID
					// Update settings with the found UUID
					updates := models.UpdateSettingsRequest{
						ProPresenterPlaylistUUID: &pl.ID.UUID,
					}
					h.db.UpdateSettings(&updates)
					break
				}
			}
		}
	}

	// Add song to playlist using pro_uuid
	err = h.propresenter.AddToPlaylist(playlistUUID, *song.ProUUID)
	if err != nil {
		log.Printf("Error adding song to ProPresenter playlist: %v", err)
		return c.Status(503).JSON(fiber.Map{
			"error":      "Failed to sync with ProPresenter",
			"message":    err.Error(),
			"song_title": song.Title,
			"playlist":   playlistName,
		})
	}

	uuid := *song.ProUUID

	// Apply theme if specified (ProPresenter API endpoint: PUT /v1/presentation/{uuid}/theme/{theme_uuid})
	// Note: Theme application requires theme UUID lookup - to be implemented if needed
	if req.ThemeName != "" {
		log.Printf("Theme application requested: %s (feature pending ProPresenter theme API integration)", req.ThemeName)
	}

	return c.JSON(fiber.Map{
		"success":      true,
		"message":      "Song added to ProPresenter playlist",
		"song_title":   song.Title,
		"playlist":     playlistName,
		"pp_item_uuid": uuid,
	})
}

// ProPresenterTrigger triggers a library item in ProPresenter
func (h *Handler) ProPresenterTrigger(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	var req struct {
		UUID      string `json:"uuid"`
		SongTitle string `json:"song_title"`
	}

	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	uuid := req.UUID

	// If no UUID, try to find by title
	if uuid == "" && req.SongTitle != "" {
		item, err := h.propresenter.FindSongByTitle(req.SongTitle)
		if err != nil {
			return c.Status(404).JSON(fiber.Map{"error": "Song not found in ProPresenter library"})
		}
		uuid = item.ID.UUID
	}

	if uuid == "" {
		return c.Status(400).JSON(fiber.Map{"error": "uuid or song_title is required"})
	}

	if err := h.propresenter.TriggerLibraryItem(uuid); err != nil {
		log.Printf("Error triggering ProPresenter item: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": err.Error()})
	}

	return c.JSON(fiber.Map{
		"success": true,
		"message": "Song triggered in ProPresenter",
		"uuid":    uuid,
	})
}

// ProPresenterNextSlide advances to the next slide
func (h *Handler) ProPresenterNextSlide(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	if err := h.propresenter.TriggerNextSlide(); err != nil {
		return c.Status(500).JSON(fiber.Map{"error": err.Error()})
	}

	return c.JSON(fiber.Map{"success": true, "message": "Advanced to next slide"})
}

// ProPresenterPreviousSlide goes to the previous slide
func (h *Handler) ProPresenterPreviousSlide(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	if err := h.propresenter.TriggerPreviousSlide(); err != nil {
		return c.Status(500).JSON(fiber.Map{"error": err.Error()})
	}

	return c.JSON(fiber.Map{"success": true, "message": "Went to previous slide"})
}

// ProPresenterClear clears a layer in ProPresenter
func (h *Handler) ProPresenterClear(c *fiber.Ctx) error {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return c.Status(503).JSON(fiber.Map{"error": "ProPresenter integration is not enabled"})
	}

	layer := c.Query("layer", "slide")

	if err := h.propresenter.ClearLayer(layer); err != nil {
		return c.Status(500).JSON(fiber.Map{"error": err.Error()})
	}

	return c.JSON(fiber.Map{"success": true, "message": "Layer cleared", "layer": layer})
}

// ============ Settings Handlers ============

// GetSettings retrieves the current settings
func (h *Handler) GetSettings(c *fiber.Ctx) error {
	settings, err := h.db.GetSettings()
	if err != nil {
		log.Printf("Error getting settings: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve settings"})
	}

	return c.JSON(settings)
}

// UpdateSettings updates the settings
func (h *Handler) UpdateSettings(c *fiber.Ctx) error {
	var req models.UpdateSettingsRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	settings, err := h.db.UpdateSettings(&req)
	if err != nil {
		log.Printf("Error updating settings: %v", err)
		return c.Status(500).JSON(fiber.Map{
			"error":   "Failed to update settings",
			"details": err.Error(),
		})
	}

	// Reconfigure ProPresenter client with new settings
	if h.propresenter != nil {
		if settings.ProPresenterHost != "" && settings.ProPresenterPort > 0 {
			ppConfig := &propresenter.Config{
				Host:       settings.ProPresenterHost,
				Port:       fmt.Sprintf("%d", settings.ProPresenterPort),
				Enabled:    true,
				PlaylistID: settings.ProPresenterPlaylist,
			}
			if err := h.propresenter.Reconfigure(ppConfig); err != nil {
				log.Printf("Warning: Failed to reconfigure ProPresenter: %v", err)
			} else {
				if h.propresenter.IsConnected() {
					log.Printf("✅ ProPresenter reconfigured and connected: %s:%d", settings.ProPresenterHost, settings.ProPresenterPort)
				} else {
					log.Printf("⚠️  ProPresenter reconfigured but not connected: %s:%d", settings.ProPresenterHost, settings.ProPresenterPort)
				}
			}
		} else {
			// Disable if settings are empty
			h.propresenter.Reconfigure(nil)
		}
	}

	return c.JSON(settings)
}

// ============ Queue Handlers ============

// GetQueue returns all items in the queue
func (h *Handler) GetQueue(c *fiber.Ctx) error {
	items, err := h.db.GetQueue()
	if err != nil {
		log.Printf("Error getting queue: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to retrieve queue"})
	}

	return c.JSON(items)
}

// AddToQueue adds a song to the queue
// syncSongToLivePlaylist adds a song's ProPresenter presentation (by pro_uuid)
// to the configured playlist (settings.propresenter_playlist, e.g. "Live").
// Best-effort companion to queue/live actions — callers treat errors as
// non-fatal. Returns the playlist name used.
func (h *Handler) syncSongToLivePlaylist(song *models.Song) (string, error) {
	if h.propresenter == nil || !h.propresenter.IsEnabled() {
		return "", fmt.Errorf("propresenter integration is not enabled")
	}
	if song.ProUUID == nil || *song.ProUUID == "" {
		return "", fmt.Errorf("song has no pro_uuid")
	}

	settings, err := h.db.GetSettings()
	if err != nil {
		return "", fmt.Errorf("failed to retrieve settings: %w", err)
	}

	playlistUUID := settings.ProPresenterPlaylistUUID
	if playlistUUID == "" || playlistUUID == "00000000-0000-0000-0000-000000000000" {
		playlistUUID = settings.LivePlaylistUUID
	}
	playlistName := settings.ProPresenterPlaylist
	if playlistName == "" {
		playlistName = "Live"
	}

	// Resolve (and cache) the playlist UUID by name if settings don't have it.
	if playlistUUID == "" || playlistUUID == "00000000-0000-0000-0000-000000000000" {
		playlists, err := h.propresenter.GetPlaylists()
		if err != nil {
			return playlistName, fmt.Errorf("failed to list playlists: %w", err)
		}
		for _, pl := range playlists {
			if strings.EqualFold(pl.ID.Name, playlistName) {
				playlistUUID = pl.ID.UUID
				uuid := pl.ID.UUID
				h.db.UpdateSettings(&models.UpdateSettingsRequest{ProPresenterPlaylistUUID: &uuid})
				break
			}
		}
		if playlistUUID == "" || playlistUUID == "00000000-0000-0000-0000-000000000000" {
			return playlistName, fmt.Errorf("playlist %q not found in ProPresenter", playlistName)
		}
	}

	if err := h.propresenter.AddToPlaylist(playlistUUID, *song.ProUUID); err != nil {
		return playlistName, err
	}
	return playlistName, nil
}

func (h *Handler) AddToQueue(c *fiber.Ctx) error {
	var req models.AddToQueueRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	if req.SongID == "" {
		return c.Status(400).JSON(fiber.Map{"error": "song_id is required"})
	}

	// Verify song exists
	song, err := h.db.GetSong(req.SongID)
	if err != nil {
		return c.Status(404).JSON(fiber.Map{"error": "Song not found"})
	}

	item, err := h.db.AddToQueue(req.SongID)
	if err != nil {
		if err.Error() == "song already in queue" {
			return c.Status(409).JSON(fiber.Map{"error": "Song already in queue"})
		}
		log.Printf("Error adding to queue: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to add song to queue"})
	}

	// Mirror the queue into ProPresenter's playlist (best-effort, async —
	// ProPresenter being offline must never break the queue).
	if h.propresenter != nil && h.propresenter.IsEnabled() {
		songCopy := *song
		go func() {
			if playlist, err := h.syncSongToLivePlaylist(&songCopy); err != nil {
				log.Printf("ProPresenter queue sync skipped for %q: %v", songCopy.Title, err)
			} else {
				log.Printf("Queued %q added to ProPresenter playlist %q", songCopy.Title, playlist)
			}
		}()
	}

	h.notifyQueueChange()
	return c.Status(201).JSON(item)
}

// RemoveFromQueue removes an item from the queue by queue item ID
func (h *Handler) RemoveFromQueue(c *fiber.Ctx) error {
	idStr := c.Params("id")
	if idStr == "" {
		return c.Status(400).JSON(fiber.Map{"error": "ID is required"})
	}

	var id int
	if _, err := fmt.Sscanf(idStr, "%d", &id); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid ID format"})
	}

	err := h.db.RemoveFromQueue(id)
	if err != nil {
		if err.Error() == "queue item not found" {
			return c.Status(404).JSON(fiber.Map{"error": "Queue item not found"})
		}
		log.Printf("Error removing from queue: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to remove item from queue"})
	}

	h.notifyQueueChange()
	return c.JSON(fiber.Map{"message": "Item removed from queue successfully"})
}

// RemoveFromQueueBySong removes an item from the queue by song ID
func (h *Handler) RemoveFromQueueBySong(c *fiber.Ctx) error {
	songID := c.Params("song_id")
	if songID == "" {
		return c.Status(400).JSON(fiber.Map{"error": "song_id is required"})
	}

	err := h.db.RemoveFromQueueBySongID(songID)
	if err != nil {
		if err.Error() == "song not in queue" {
			return c.Status(404).JSON(fiber.Map{"error": "Song not in queue"})
		}
		log.Printf("Error removing from queue: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to remove song from queue"})
	}

	h.notifyQueueChange()
	return c.JSON(fiber.Map{"message": "Song removed from queue successfully"})
}

// ReorderQueue updates the positions of queue items
func (h *Handler) ReorderQueue(c *fiber.Ctx) error {
	var req models.ReorderQueueRequest
	if err := c.BodyParser(&req); err != nil {
		return c.Status(400).JSON(fiber.Map{"error": "Invalid request body"})
	}

	if len(req.Items) == 0 {
		return c.Status(400).JSON(fiber.Map{"error": "items array is required"})
	}

	err := h.db.ReorderQueue(req.Items)
	if err != nil {
		log.Printf("Error reordering queue: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to reorder queue"})
	}

	h.notifyQueueChange()
	return c.JSON(fiber.Map{"message": "Queue reordered successfully"})
}

// ClearQueue removes all items from the queue
func (h *Handler) ClearQueue(c *fiber.Ctx) error {
	err := h.db.ClearQueue()
	if err != nil {
		log.Printf("Error clearing queue: %v", err)
		return c.Status(500).JSON(fiber.Map{"error": "Failed to clear queue"})
	}

	h.notifyQueueChange()
	return c.JSON(fiber.Map{"message": "Queue cleared successfully"})
}
