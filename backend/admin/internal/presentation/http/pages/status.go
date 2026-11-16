package pages

import (
	"encoding/json"
	"fmt"

	"github.com/gofiber/fiber/v2"

	"admin/internal/presentation/http/response"
)

// Status reports saved page mappings without downloading their contents.
func (h *Handler) Status(c *fiber.Ctx) error {
	var request struct {
		Names []string `json:"names"`
	}
	if err := json.Unmarshal(c.Body(), &request); err != nil {
		return response.Resp400(c, fmt.Errorf("invalid page status request: %w", err))
	}
	status, err := h.Container.Cassandra.PageStatus(c.UserContext(), request.Names)
	if err != nil {
		return response.RespErr(c, err)
	}
	return c.JSON(struct {
		Exists map[string]bool `json:"exists"`
	}{Exists: status})
}
