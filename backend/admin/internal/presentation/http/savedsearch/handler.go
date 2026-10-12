package savedsearch

import (
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/gofiber/fiber/v2"

	"admin/internal/app"
	"admin/internal/infrastructure/persistence/cassandra"
	"admin/internal/presentation/http/deps"
	"admin/internal/presentation/http/response"
	"admin/settings"
)

const maxSavedSearchBodyBytes = 128 * 1024

type Handler struct {
	deps.Handler
}

type request struct {
	Path   string `json:"path"`
	Search string `json:"search"`
}

type createResponse struct {
	ID        string    `json:"id"`
	ExpiresAt time.Time `json:"expires_at"`
}

type getResponse struct {
	Path      string    `json:"path"`
	Search    string    `json:"search"`
	ExpiresAt time.Time `json:"expires_at"`
}

func NewHandler(container *app.Container) *Handler {
	return &Handler{Handler: deps.New(container)}
}

func (h *Handler) Create(c *fiber.Ctx) error {
	if len(c.Body()) > maxSavedSearchBodyBytes {
		return c.Status(fiber.StatusRequestEntityTooLarge).JSON(response.ErrorResponse{Error: "saved search is too large"})
	}
	var body request
	if err := json.Unmarshal(c.Body(), &body); err != nil {
		return response.Resp400(c, err)
	}
	if body.Path != "/table" && body.Path != "/tree" {
		return response.Resp400(c, errors.New("saved search path must be /table or /tree"))
	}
	if len(body.Search) < 2 || len(body.Search) > maxSavedSearchBodyBytes || body.Search[0] != '?' {
		return response.Resp400(c, errors.New("saved search must be a bounded query string"))
	}
	record, err := h.Container.Cassandra.CreateSavedSearch(c.UserContext(), body.Path, body.Search, settings.C.SavedSearchMaxStorageBytes)
	if errors.Is(err, cassandra.ErrSavedSearchCapacity) {
		c.Set("Retry-After", "3600")
		return c.Status(fiber.StatusServiceUnavailable).JSON(response.ErrorResponse{Error: "saved search capacity is temporarily unavailable"})
	}
	if err != nil {
		return response.RespErr(c, err)
	}
	return c.Status(fiber.StatusCreated).JSON(createResponse{ID: record.ID, ExpiresAt: record.ExpiresAt})
}

func (h *Handler) Get(c *fiber.Ctx) error {
	record, err := h.Container.Cassandra.GetSavedSearch(c.UserContext(), c.Params("id"))
	if errors.Is(err, sql.ErrNoRows) {
		return response.Resp404(c)
	}
	if err != nil {
		return response.RespErr(c, err)
	}
	return response.JSON(c, getResponse{Path: record.Path, Search: record.Search, ExpiresAt: record.ExpiresAt})
}
