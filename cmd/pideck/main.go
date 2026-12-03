package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, input io.Reader, output io.Writer) error {
	if len(args) < 2 || args[0] != "workflow" {
		return errors.New("usage: pideck workflow start|status|cancel [--addr 127.0.0.1:PORT] [--project DIR | --id RUN_ID]")
	}
	flags := flag.NewFlagSet("pideck workflow "+args[1], flag.ContinueOnError)
	addr := flags.String("addr", os.Getenv("PIDECK_ADDR"), "desktop loopback address (host:port)")
	project := flags.String("project", ".", "project directory")
	id := flags.String("id", "", "workflow run ID")
	if err := flags.Parse(args[2:]); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("unexpected positional argument")
	}
	host, _, err := net.SplitHostPort(*addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return errors.New("set --addr or PIDECK_ADDR to the desktop loopback address with its port")
	}
	token := os.Getenv("PIDECK_TOKEN")
	if token == "" {
		return errors.New("PIDECK_TOKEN is required")
	}
	action := args[1]
	payload := map[string]any{"action": action}
	switch action {
	case "start":
		root, err := filepath.Abs(*project)
		if err != nil {
			return err
		}
		raw, err := io.ReadAll(io.LimitReader(input, (1<<20)+1))
		data := bytes.TrimSpace(raw)
		if err != nil || len(raw) > 1<<20 || !json.Valid(data) || len(data) == 0 || data[0] != '{' {
			return errors.New("provide a workflow request JSON object on stdin (up to 1 MiB)")
		}
		payload["project"], payload["request"] = root, json.RawMessage(data)
	case "status", "cancel":
		if *id == "" {
			return errors.New("--id is required")
		}
		payload["id"] = *id
	default:
		return errors.New("expected start, status or cancel")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, "http://"+*addr+"/api/local/workflows", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 35 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		var failure struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 16<<10)).Decode(&failure)
		return fmt.Errorf("workflow %s: %s %s", action, res.Status, failure.Error)
	}
	_, err = io.Copy(output, res.Body)
	return err
}
