local version = ...
local api, fn = vim.api, vim.fn
local blue, red, gold = 'Function', 'Statement', 'Constant'
local green, teal, muted = 'DiagnosticOk', 'DiagnosticInfo', 'NonText'

-- Use the active colorscheme and measure cells, not UTF-8 bytes.
local function layout(width, height)
  local lines = {}
  local function line(...)
    local chunks, cells = { ... }, 0
    for i, chunk in ipairs(chunks) do
      if type(chunk) == 'string' then
        chunk = { chunk, 'Normal' }
        chunks[i] = chunk
      end
      cells = cells + fn.strdisplaywidth(chunk[1])
    end
    table.insert(chunks, 1, { string.rep(' ', math.floor((width - cells) / 2)), 'Normal' })
    table.insert(lines, chunks)
  end
  local function rule()
    line({ string.rep('─', 44), muted })
  end
  local function hint(command, description)
    line(
      'type  ',
      { ':', muted },
      command,
      { '<Enter>', muted },
      string.rep(' ', 14 - #command) .. description .. string.rep(' ', 16 - #description)
    )
  end

  if width >= 21 and height >= 6 then
    line({ '╭────╮', red }, '               ')
    line(
      { '││', blue },
      '  ',
      { '││', red },
      '         ',
      { '│', blue },
      { ' ╲ ', teal },
      { '││', green }
    )
    line(
      { '││', blue },
      { '───╯', red },
      { '││', gold },
      { '   ×   ', muted },
      { '││', blue },
      { '╲╲', teal },
      { '││', green }
    )
    line(
      { '││', blue },
      '    ',
      { '││', gold },
      '       ',
      { '││', blue },
      { ' ╲ ', teal },
      { '│', green }
    )
    line('')
  end
  line(
    { 'P', blue },
    { 'i', gold },
    { ' × ', muted },
    { 'NV', blue },
    { 'IM', green },
    { ' v' .. version, muted }
  )
  if width >= 44 and height >= 10 then
    rule()
    line('Neovim inside Pi Roam.')
    line('https://github.com/LittleJianCH/pi-nvim')
    rule()
    if height >= 15 then
      hint('help nvim', 'if you are new!')
      hint('checkhealth', 'to optimize Nvim')
      hint('q', 'to exit')
      hint('help', 'for help')
      rule()
    end
    if height >= 19 then
      hint('help news', 'for Nvim news')
      rule()
      line('Help poor children in Uganda!')
      hint('help Kuwasha', 'for information')
    end
  end
  for _ = 1, math.floor((height - #lines) / 2) do
    table.insert(lines, 1, { { '', 'Normal' } })
  end
  return lines
end

local function show()
  if
    vim.o.shortmess:find('I')
    or fn.argc() ~= 0
    or #api.nvim_list_wins() ~= 1
    or vim.bo.buftype ~= ''
    or vim.bo.filetype ~= ''
    or not vim.bo.modifiable
    or vim.bo.modified
    or api.nvim_buf_get_name(0) ~= ''
    or api.nvim_buf_line_count(0) ~= 1
    or api.nvim_get_current_line() ~= ''
    or fn.strdisplaywidth('─') ~= 1
    or fn.mode() ~= 'n'
  then
    return
  end
  -- Neovim otherwise paints its own intro over our virtual lines on first redraw.
  vim.opt.shortmess:append('I')
  -- Virtual lines leave the initial buffer, undo history and first key untouched.
  local buf, win = api.nvim_get_current_buf(), api.nvim_get_current_win()
  local ns = api.nvim_create_namespace('pi-nvim.intro')
  local group = api.nvim_create_augroup('PiNvimIntro', { clear = true })
  local function dismiss()
    if not group then
      return
    end
    vim.on_key(nil, ns)
    vim.opt.shortmess:remove('I')
    api.nvim_del_augroup_by_id(group)
    group = nil
    if api.nvim_buf_is_valid(buf) then
      api.nvim_buf_clear_namespace(buf, ns, 0, -1)
    end
  end
  local function draw()
    if not api.nvim_win_is_valid(win) or api.nvim_win_get_buf(win) ~= buf then
      dismiss()
      return
    end
    local width = api.nvim_win_get_width(win) - fn.getwininfo(win)[1].textoff
    local height = api.nvim_win_get_height(win) - 1
    api.nvim_buf_clear_namespace(buf, ns, 0, -1)
    if width >= 16 and height > 0 then
      api.nvim_buf_set_extmark(buf, ns, 0, 0, { virt_lines = layout(width, height) })
    end
  end
  api.nvim_create_autocmd({ 'WinResized', 'VimResized' }, { group = group, callback = draw })
  api.nvim_create_autocmd(
    { 'BufLeave', 'WinLeave', 'ModeChanged', 'TextChanged', 'BufReadPre', 'FileType' },
    { group = group, callback = dismiss }
  )
  vim.on_key(function()
    vim.schedule(dismiss)
  end, ns)
  draw()
end

-- Run after the user's startup handlers and the built-in intro screen.
api.nvim_create_autocmd('VimEnter', {
  once = true,
  callback = function()
    vim.schedule(show)
  end,
})
