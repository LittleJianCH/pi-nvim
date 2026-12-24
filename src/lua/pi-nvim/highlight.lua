local b, line, last = ...
local api = vim.api
local ns = api.nvim_create_namespace('pinvim.agent.highlight')
api.nvim_buf_clear_namespace(b, ns, 0, -1)
local id = api.nvim_buf_set_extmark(
  b,
  ns,
  line - 1,
  0,
  { end_row = last, hl_group = 'Visual', hl_eol = true }
)
vim.defer_fn(function()
  pcall(api.nvim_buf_del_extmark, b, ns, id)
end, 3000)
