package client

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"mime"
	"strings"
	"time"
)

type Image struct {
	MimeType string
	Data     []byte
}

type Event struct {
	Kind      string
	SessionID string
	Data      Object
	Page      *Page
}

func (client *Client) enter(key string) bool {
	client.mu.Lock()
	defer client.mu.Unlock()
	if client.active[key] {
		return false
	}
	client.active[key] = true
	if key == "send:"+client.watchID {
		client.sendEpoch++
	}
	return true
}

func (client *Client) leave(key string) {
	client.mu.Lock()
	delete(client.active, key)
	if key == "send:"+client.watchID && client.settled != nil {
		select {
		case client.settled <- struct{}{}:
		default:
		}
	}
	if key == "watch" {
		client.watchID = ""
		client.settled = nil
	}
	client.mu.Unlock()
}

func (client *Client) sendState() (uint64, bool) {
	client.mu.Lock()
	defer client.mu.Unlock()
	return client.sendEpoch, client.active["send:"+client.watchID]
}

func (client *Client) Send(ctx context.Context, id, messageID, text string, images []Image, emit func(Event)) error {
	if segment(id) == "" || strings.TrimSpace(messageID) == "" || (len(images) == 0 && strings.TrimSpace(text) == "") || len(images) > 4 {
		return ErrInvalid
	}
	parts := []Object{{"type": "text", "text": text}}
	for _, image := range images {
		if len(image.Data) == 0 || base64.StdEncoding.EncodedLen(len(image.Data)) > 2<<20 || !strings.HasPrefix(image.MimeType, "image/") {
			return ErrInvalid
		}
		parts = append(parts, Object{"type": "file", "mediaType": image.MimeType, "data": base64.StdEncoding.EncodeToString(image.Data)})
	}
	if !client.enter("send:" + id) {
		return ErrBusy
	}
	defer client.leave("send:" + id)
	body := Object{"id": id, "messageId": messageID, "messages": []Object{{"role": "user", "parts": parts}}}
	return client.stream(ctx, "/api/chat", body, func(kind string, data Object) error {
		if kind == "error" {
			return ErrRejected
		}
		if emit != nil {
			emit(Event{Kind: kind, SessionID: id, Data: data})
		}
		return nil
	})
}

func (client *Client) stream(parent context.Context, path string, body Object, emit func(string, Object) error) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	defer context.AfterFunc(client.revoked, cancel)()
	const idle = 50 * time.Second
	timer := time.AfterFunc(idle, cancel)
	defer timer.Stop()
	response, err := client.open(ctx, path, body, true)
	if err != nil {
		if ctx.Err() != nil {
			return client.failure(parent)
		}
		return err
	}
	defer response.Body.Close()
	media, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if media != "text/event-stream" {
		return ErrProtocol
	}
	if body == nil {
		if err := emit("connected", nil); err != nil {
			return err
		}
	}
	const limit = 16 << 20
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 8192), limit)
	var payload strings.Builder
	var name string
	for scanner.Scan() {
		timer.Reset(idle)
		line := scanner.Text()
		if line != "" {
			field, value, _ := strings.Cut(line, ":")
			value = strings.TrimPrefix(value, " ")
			switch field {
			case "event":
				name = value
			case "data":
				if payload.Len()+len(value) > limit {
					return ErrProtocol
				}
				payload.WriteString(value)
				payload.WriteByte('\n')
			}
			continue
		}
		if payload.Len() == 0 {
			name = ""
			continue
		}
		data := strings.TrimSpace(payload.String())
		payload.Reset()
		kind := name
		name = ""
		if data == "[DONE]" {
			if err := emit("done", nil); err != nil {
				return err
			}
			if body != nil {
				return nil
			}
			continue
		}
		var frame Object
		if json.Unmarshal([]byte(data), &frame) != nil || frame == nil {
			return ErrProtocol
		}
		if kind == "" {
			kind, _ = frame["type"].(string)
		}
		if kind == "" {
			return ErrProtocol
		}
		if err := emit(kind, frame); err != nil {
			return err
		}
	}
	return client.failure(parent)
}

func transient(err error) bool {
	var status HTTPError
	return errors.Is(err, ErrNetwork) || errors.Is(err, context.DeadlineExceeded) || errors.As(err, &status) && (status == 408 || status == 429 || status >= 500)
}

func retryDelay(attempt int) time.Duration {
	base := time.Second << min(attempt, 5)
	return base/2 + rand.N(base/2)
}

func (client *Client) subscribe(ctx context.Context, id, path string, events chan<- Event) error {
	for attempt := 0; ; attempt++ {
		started := time.Now()
		publish := func(kind string, data Object) error {
			select {
			case events <- Event{Kind: kind, SessionID: id, Data: data}:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		err := client.stream(ctx, path, nil, publish)
		if !transient(err) {
			return err
		}
		if time.Since(started) > 30*time.Second {
			attempt = 0
		}
		if err := publish("offline", nil); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(retryDelay(attempt)):
		}
	}
}

func (client *Client) Watch(parent context.Context, id string, emit func(Event)) error {
	if emit == nil || (id != "" && segment(id) == "") {
		return ErrInvalid
	}
	if !client.enter("watch") {
		return ErrBusy
	}
	defer client.leave("watch")
	settled := make(chan struct{}, 1)
	client.mu.Lock()
	client.watchID, client.settled = id, settled
	client.mu.Unlock()
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	events := make(chan Event, 32)
	failures := make(chan error, 2)
	go func() { failures <- client.subscribe(ctx, "", "/api/events", events) }()
	if id != "" {
		go func() { failures <- client.subscribe(ctx, id, sessionPath(id, "stream"), events) }()
	}
	type snapshot struct {
		page      Page
		revision  uint64
		sendEpoch uint64
		err       error
	}
	pages := make(chan snapshot, 1)
	var revision uint64
	var loading, pending, streaming bool
	refresh := func() {
		if id == "" {
			return
		}
		sendEpoch, sending := client.sendState()
		if loading || streaming || sending {
			pending = true
			return
		}
		loading, pending = true, false
		go func(epoch uint64) {
			page, err := client.History(ctx, id, nil, 40)
			pages <- snapshot{page, epoch, sendEpoch, err}
		}(revision)
	}
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-failures:
			return err
		case <-tick.C:
			refresh()
		case <-settled:
			refresh()
		case result := <-pages:
			loading = false
			if result.err != nil && !transient(result.err) {
				return result.err
			}
			sendEpoch, sending := client.sendState()
			if result.err == nil && result.revision == revision && result.sendEpoch == sendEpoch && !sending && !streaming {
				emit(Event{Kind: "history", SessionID: id, Page: &result.page})
			}
			if pending {
				refresh()
			}
		case event := <-events:
			switch event.Kind {
			case "connected", "offline":
				if event.SessionID != "" {
					revision++
					streaming = false
					refresh()
				}
			case "state":
				refresh()
			case "start":
				revision++
				streaming = true
			case "done", "error":
				revision++
				streaming = false
				refresh()
			}
			emit(event)
		}
	}
}
