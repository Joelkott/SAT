package remote

import (
	"errors"
	"testing"
	"time"
)

// The control window keeps its id and lease across a reload (frontend stores
// both per tab), and a reopened page reclaims the browser's id once the old
// lease goes stale. Either way the paired phone must still reach it.
func TestControlReloadAndReopenKeepPhonePaired(t *testing.T) {
	h, clk := newFakeHub()
	const id, lease = "ctl_0123456789abcdef", "lease_0123456789abcdef"

	ci, err := h.IssueCode(id, lease, "worship", "alice", false)
	if err != nil {
		t.Fatal(err)
	}
	tok, _, err := h.Claim("1.2.3.4", "alice", "worship", ci.Code, "Phone")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.Poll(id, lease, "worship", "alice", 0); err != nil {
		t.Fatal(err)
	}

	// Reload: same id + same lease, immediately — no conflict.
	if _, err := h.Poll(id, lease, "worship", "alice", 0); err != nil {
		t.Fatalf("reload with same lease: %v", err)
	}

	// Reopen (new tab, new lease) while the old page was just seen: conflict…
	const lease2 = "lease_fedcba9876543210"
	if _, err := h.Poll(id, lease2, "worship", "alice", 0); !errors.Is(err, ErrLeaseConflict) {
		t.Fatalf("fresh old lease: want conflict, got %v", err)
	}
	// …until it goes stale; then the new page takes the same id over.
	clk.Add(LeaseStale + time.Second)
	if _, err := h.Poll(id, lease2, "worship", "alice", 0); err != nil {
		t.Fatalf("after stale: %v", err)
	}

	// The phone is still paired to that control window, and it's online.
	p, err := h.ResolvePair(tok, "alice", "worship")
	if err != nil {
		t.Fatalf("phone pair lost: %v", err)
	}
	if st := h.Status(p); !st.Paired || !st.ControlOnline {
		t.Fatalf("status after reopen: %+v", st)
	}
}
