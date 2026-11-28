package remote

import (
	"errors"
	"testing"
)

// flakyStore fails lookups like a database that is restarting.
type flakyStore struct {
	PairStore
	fail bool
}

func (s *flakyStore) ByTokenHash(h []byte) (Pair, error) {
	if s.fail {
		return Pair{}, errors.New("driver: bad connection")
	}
	return s.PairStore.ByTokenHash(h)
}

// A storage error must not look like an unpair: pair_invalid makes the phone
// delete its token for good.
func TestResolvePairStoreErrorIsNotPairInvalid(t *testing.T) {
	st := &flakyStore{PairStore: NewMemStore()}
	h := NewHub(st)

	if _, err := h.ResolvePair("unknown-token", "media", "media"); !errors.Is(err, ErrPairInvalid) {
		t.Fatalf("unknown token: want ErrPairInvalid, got %v", err)
	}

	st.fail = true
	_, err := h.ResolvePair("some-token", "media", "media")
	if err == nil || errors.Is(err, ErrPairInvalid) {
		t.Fatalf("store error: want a non-pair_invalid error, got %v", err)
	}
}
