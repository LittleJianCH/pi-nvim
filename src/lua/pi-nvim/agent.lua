local r, deadline, remote, file_pane = ...
local api, uv, fn = vim.api, vim.uv, vim.fn
local embedded = require('pinvim.embedded')
local selection = embedded.selection

local MAX_INDEX = 2147483647
local MAX_PATH_BYTES = 4096
local MAX_RESULT_ITEMS = 100
local MAX_RESULT_BYTES = 65536
local MAX_BUFFER_LINES = 500
local MAX_DIFF_BYTES = 512 * 1024
local MAX_DIFF_LINES = 50000
local MAX_OPEN_BYTES = 8 * 1024 * 1024
local MAX_QUICKFIX_TEXT_BYTES = 1024

local sec, usec = uv.gettimeofday()
assert(sec * 1000 + usec / 1000 < deadline, 'Expired bridge request')

local function is_valid_file(path, allow_new)
  if #path > MAX_PATH_BYTES or path:find('%c') or path:sub(1, 1) ~= '/' then
    return false
  end
  local real = uv.fs_realpath(path)
  if real then
    local stat = uv.fs_stat(real)
    return stat and stat.type == 'file'
  end
  -- New buffers may not yet exist. Do not treat dangling links as new.
  local _, _, code = uv.fs_lstat(path)
  return allow_new and code == 'ENOENT' and uv.fs_realpath(vim.fs.dirname(path)) ~= nil
end

local function is_allowed_buffer(b)
  if not api.nvim_buf_is_valid(b) or not vim.bo[b].buflisted or vim.bo[b].buftype ~= '' then
    return false
  end
  local name = api.nvim_buf_get_name(b)
  return name == '' or is_valid_file(name, true)
end

local function positive(n)
  assert(
    type(n) == 'number' and n >= 1 and n <= MAX_INDEX and math.floor(n) == n,
    'Invalid position'
  )
  return n
end

local function buffer_info(b)
  return {
    buffer = b,
    path = api.nvim_buf_get_name(b),
    modified = vim.bo[b].modified,
    loaded = api.nvim_buf_is_loaded(b),
    filetype = vim.bo[b].filetype:sub(1, 128),
    total = api.nvim_buf_line_count(b),
  }
end

local function require_buffer(bufnr)
  local b = bufnr and positive(bufnr) or api.nvim_get_current_buf()
  assert(
    is_allowed_buffer(b) and api.nvim_buf_is_loaded(b),
    'Expected a loaded normal listed buffer'
  )
  return b
end

local function require_normal_mode()
  local mode = api.nvim_get_mode()
  assert(
    mode.mode == 'n' and fn.getcmdwintype() == '' and not mode.blocking,
    'Navigation requires normal mode'
  )
end

local function cursor_context(b)
  local data = buffer_info(b)
  local cursor = api.nvim_win_get_cursor(0)
  data.mode = api.nvim_get_mode().mode
  data.line = cursor[1]
  data.column = cursor[2] + 1
  return data
end

local function collect_bounded(items, measure_and_build)
  local out, bytes = {}, 0
  for _, item in ipairs(items) do
    local entry, size = measure_and_build(item)
    if entry ~= nil then
      bytes = bytes + size
      if #out >= MAX_RESULT_ITEMS or bytes > MAX_RESULT_BYTES then
        return out, true
      end
      table.insert(out, entry)
    end
  end
  return out, false
end

local function with_open_file(path, callback)
  local fd = assert(uv.fs_open(path, 'r', 0))
  local ok, result = pcall(callback, fd)
  uv.fs_close(fd)
  assert(ok, result)
  return result
end

local function with_options(overrides, callback)
  local saved = {}
  for k, v in pairs(overrides) do
    saved[k] = vim.o[k]
    vim.o[k] = v
  end
  local ok, result = pcall(callback)
  for k, v in pairs(saved) do
    vim.o[k] = v
  end
  assert(ok, result)
  return result
end

local function move_cursor(b, line, column)
  local total = api.nvim_buf_line_count(b)
  assert(line <= total, 'Line out of range')
  api.nvim_win_set_cursor(0, { line, column - 1 })
  return cursor_context(b)
end

local handlers = {}

-- Full access for agents of the connected session. Serialize before RPC so
-- unsupported or oversized results fail here rather than in the transport.
function handlers.lua()
  local run = assert(loadstring(r.code, '@pi-agent'))
  local value = run()
  if value == nil then
    value = vim.NIL
  end
  local json = vim.json.encode({ value = value })
  assert(#json <= MAX_RESULT_BYTES, 'Lua result too large')
  return { json = json }
end

-- Editor scope
function handlers.buffers()
  local buffers, truncated = collect_bounded(api.nvim_list_bufs(), function(b)
    if not is_allowed_buffer(b) then
      return nil, 0
    end
    local entry = buffer_info(b)
    return entry, #entry.path
  end)
  return { buffers = buffers, truncated = truncated }
end

-- Current/requested buffer read scope
function handlers.context()
  local b = require_buffer()
  local data = cursor_context(b)
  data.selection = selection.range(data.mode)
  return data
end

function handlers.selection()
  local b = require_buffer()
  return selection.read(b, api.nvim_get_mode().mode)
end

function handlers.buffer()
  local b = require_buffer(r.buffer)
  local total = api.nvim_buf_line_count(b)
  local start = positive(r.start or 1)
  local last = math.min(positive(r['end'] or total), total)
  assert(start <= last, 'Invalid buffer range')
  local stop = math.min(start + MAX_BUFFER_LINES - 1, last)
  local offset = api.nvim_buf_get_offset(b, start - 1)
  while stop >= start and api.nvim_buf_get_offset(b, stop) - offset > MAX_RESULT_BYTES do
    stop = stop - 1
  end
  assert(stop >= start, 'Line too long')
  return {
    buffer = b,
    path = api.nvim_buf_get_name(b),
    start = start,
    ['end'] = stop,
    lines = api.nvim_buf_get_lines(b, start - 1, stop, true),
    truncated = stop < last,
  }
end

function handlers.diagnostics()
  local b = require_buffer()
  local diagnostics, truncated = collect_bounded(vim.diagnostic.get(b), function(d)
    return {
      line = d.lnum + 1,
      column = d.col + 1,
      severity = d.severity,
      message = d.message,
    },
      #d.message
  end)
  return { diagnostics = diagnostics, truncated = truncated }
end

function handlers.diff()
  local b = require_buffer()
  local total = api.nvim_buf_line_count(b)
  local path = api.nvim_buf_get_name(b)
  assert(is_valid_file(path, false), 'Diff requires an existing file')
  assert(
    api.nvim_buf_get_offset(b, total) <= MAX_DIFF_BYTES and total <= MAX_DIFF_LINES,
    'Buffer too large for diff'
  )
  local expected = assert(uv.fs_stat(path))
  assert(expected.size <= MAX_DIFF_BYTES, 'File too large for diff')
  local disk = with_open_file(path, function(fd)
    local actual = uv.fs_fstat(fd)
    if
      actual
      and actual.type == 'file'
      and actual.dev == expected.dev
      and actual.ino == expected.ino
      and is_valid_file(path, false)
    then
      return uv.fs_read(fd, MAX_DIFF_BYTES + 1, 0)
    end
    return nil
  end)
  assert(disk and #disk <= MAX_DIFF_BYTES and not disk:find('%z'), 'Expected a small text file')
  if vim.bo[b].fileformat == 'dos' then
    disk = disk:gsub('\r\n', '\n')
  end
  local lines = api.nvim_buf_get_lines(b, 0, -1, true)
  local live = table.concat(lines, '\n')
  if vim.bo[b].endofline and not (disk == '' and live == '' and not vim.bo[b].modified) then
    live = live .. '\n'
  end
  local diff = (vim.text.diff or vim.diff)(disk, live, { ctxlen = 3 })
  return { diff = diff:sub(1, MAX_RESULT_BYTES), truncated = #diff > MAX_RESULT_BYTES }
end

-- Normal-mode navigation scope
function handlers.quickfix()
  local b = require_buffer()
  require_normal_mode()
  local total = api.nvim_buf_line_count(b)
  assert(vim.islist(r.items) and #r.items <= MAX_RESULT_ITEMS, 'Invalid quickfix list')
  local items = {}
  for i, item in ipairs(r.items) do
    assert(
      positive(item.line) <= total
        and type(item.text) == 'string'
        and #item.text >= 1
        and #item.text <= MAX_QUICKFIX_TEXT_BYTES
        and not item.text:find('%c'),
      'Invalid quickfix item'
    )
    items[i] = {
      bufnr = b,
      lnum = item.line,
      col = positive(item.column or 1),
      text = item.text,
    }
  end
  assert(
    fn.setqflist({}, ' ', { title = 'Pi', items = items }) == 0,
    'Could not set quickfix list'
  )
  return { count = #items }
end

function handlers.jump()
  local b = require_buffer()
  require_normal_mode()
  return move_cursor(b, positive(r.line), positive(r.column or 1))
end

function handlers.highlight()
  local b = require_buffer()
  require_normal_mode()
  local line = positive(r.line)
  local column = positive(r.column or 1)
  local total = api.nvim_buf_line_count(b)
  local last = positive(r['end'] or line)
  assert(line <= last and last <= total, 'Invalid highlight range')
  embedded.highlight(b, line, last)
  return move_cursor(b, line, column)
end

function handlers.open()
  local b = require_buffer()
  require_normal_mode()
  local line = positive(r.line or 1)
  local column = positive(r.column or 1)
  local path = r.path
  assert(path:sub(1, 1) == '/' and not path:find('%c'), 'Invalid file path')
  if remote then
    path = assert(uv.fs_realpath(path), 'Cannot resolve file')
  end
  assert(is_valid_file(path, false) and uv.fs_realpath(path) == path, 'Expected a file')
  local expected = assert(uv.fs_stat(path))
  assert(expected.size <= MAX_OPEN_BYTES, 'File too large')
  if file_pane then
    -- Sample before bufadd so rejected files never trigger filetype hooks.
    local sample = with_open_file(path, function(fd)
      local stat = assert(uv.fs_fstat(fd))
      assert(
        stat.type == 'file' and stat.dev == expected.dev and stat.ino == expected.ino,
        'File changed'
      )
      return uv.fs_read(fd, 8192, 0)
    end)
    -- Allow whitespace and ANSI escapes in logs, but not NUL or binary controls.
    assert(sample and not sample:find('[%z\1-\6\14-\26\28-\31\127]'), 'Expected a text file')
  end
  assert(
    vim.bo[b].bufhidden == '' or vim.bo[b].bufhidden == 'hide',
    'Cannot safely hide buffer'
  )
  local before = api.nvim_list_bufs()
  local target = positive(fn.bufadd(path))
  assert(
    api.nvim_buf_get_name(target) == path and vim.bo[target].buftype == '',
    'Unexpected target buffer'
  )
  if vim.list_contains(before, target) then
    assert(is_allowed_buffer(target), 'Expected a normal listed buffer')
  else
    vim.bo[target].buflisted = true
  end
  if target ~= b then
    -- Only a numeric ID reaches Ex. A person opening a file needs normal
    -- BufEnter/filetype hooks. Keep agent navigation free of autocommands.
    with_options({ modelines = 0, autowrite = false, autowriteall = false }, function()
      api.nvim_cmd({
        cmd = 'buffer',
        args = { target },
        mods = { hide = true, noautocmd = not file_pane, noswapfile = true },
      }, {})
    end)
    b = api.nvim_get_current_buf()
    assert(b == target and is_allowed_buffer(b), 'Could not open target buffer')
  end
  local result = move_cursor(b, line, column)
  if file_pane and r.line then
    vim.cmd('normal! zz')
  end
  return result
end

local handler = handlers[r.tool]
assert(handler, 'Unknown bridge tool')
return handler()
