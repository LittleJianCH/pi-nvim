// Fixed script, never interpolated from browser input. --embed owns stdio channel 1.
// The augroup lives only while the UI is attached. Coalesce bursts and cache
// diagnostics so cursor motion does not scan a large buffer's diagnostics.
export const statusBridge = String.raw`
local enabled = ...
local api = vim.api
local key = 'jian_nvim_status'
local old = vim.g[key]
if old then
  pcall(api.nvim_del_augroup_by_id, old.group)
  vim.g[key] = nil
  vim.o.laststatus, vim.o.showmode, vim.o.ruler = old.laststatus, old.showmode, old.ruler
end
if not enabled then return end
local group = api.nvim_create_augroup('JianNvimStatus', {clear=true})
vim.g[key] = {group=group,laststatus=vim.o.laststatus,showmode=vim.o.showmode,ruler=vim.o.ruler}
vim.o.laststatus, vim.o.showmode, vim.o.ruler = 0, false, false
local queued, last, counted, errors, warnings = false, nil, nil, 0, 0
local function publish()
  queued = false
  local active = vim.g[key]
  if not active or active.group ~= group then return end
  local buf = api.nvim_get_current_buf()
  if counted ~= buf then
    counted = buf
    local counts = vim.diagnostic.count(buf)
    errors = counts[vim.diagnostic.severity.ERROR] or 0
    warnings = counts[vim.diagnostic.severity.WARN] or 0
  end
  local mode = api.nvim_get_mode().mode
  local line = vim.fn.line('.')
  local visual = mode == 'v' or mode == 'V' or mode == '\022' or mode == 's' or mode == 'S' or mode == '\019'
  local path = api.nvim_buf_get_name(buf)
  local state = {
    name = vim.fn.fnamemodify(path, ':t'), path = path, mode = mode,
    modified = vim.bo.modified, readonly = vim.bo.readonly or not vim.bo.modifiable,
    filetype = vim.bo.filetype, encoding = vim.bo.fileencoding ~= '' and vim.bo.fileencoding or vim.o.encoding,
    branch = vim.b.gitsigns_head or '', line = line, column = vim.fn.virtcol('.'), total = api.nvim_buf_line_count(buf),
    selected = visual and (math.abs(vim.fn.line('v') - line) + 1) or 0,
    errors = errors, warnings = warnings,
  }
  if not vim.deep_equal(last, state) then
    last = state
    vim.rpcnotify(1, 'jian.nvim.status', state)
  end
end
local function update(ev)
  if ev.event == 'DiagnosticChanged' then counted = nil end
  if queued then return end
  queued = true
  vim.defer_fn(publish, 16)
end
api.nvim_create_autocmd({'ModeChanged','CursorMoved','CursorMovedI','WinEnter','BufEnter','BufFilePost',
  'BufWritePost','TextChanged','TextChangedI','FileType','DiagnosticChanged'},
  {group=group,callback=update})
api.nvim_create_autocmd('OptionSet',{group=group,pattern={'readonly','modifiable','fileencoding','modified'},callback=update})
api.nvim_create_autocmd('User',{group=group,pattern='GitSignsUpdate',callback=update})
update({event="Attach"})
`;
