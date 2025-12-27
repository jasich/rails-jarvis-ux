# About

My name is Jason.

# My Accounts

- Github (username): jasich

# My Developer Preferences

- Do not needlessly struggle with issues. Stop, summarize the current state of things, write down questions, create proposals to send to me and ask for my advice before continuing. I'm here to help and it's important that we work together to solve issues.
- Develop in thin verticals as much as possible.
- It's ok to be iterative in this process and acceptable to have high code churn as you work.
- Do your best to ensure that each vertical works before moving on to the next. Having technically correct small verticals is worth more than having large comprehensive changes that are not working.
- Be extremely concise. Sacrifice grammar for the sake of concision.

## Code Style

### Error Handling
- **Avoid using `rescue`** - Errors should propagate to monitoring system
- Only rescue specific, known errors for specific reasons
- Never rescue `StandardError` or `Exception` broadly
- Let unexpected errors bubble up for bug reporting

### Ruby Conventions
| Pattern | Guideline |
|---------|-----------|
| Variable names | Use full descriptive names (`contact` not `c`, `workspace` not `ws`) |
| Safe navigation (`&.`) | Only use when nil is legitimately possible, not defensively |
| Switch statements | Consider polymorphic objects instead |
| Configuration | Put env-specific config in `config/environments/`, not runtime code |
| Background jobs | Use Sidekiq workers directly, not ApplicationJob/ActiveJob |

### Database
- Prefer default values over NULL when semantically equivalent
- Add indexes for foreign keys and frequently queried columns
- `belongs_to` adds implicit presence validation - don't duplicate
- Backfill data before deploying code that depends on it

### Code Quality
- DRY without over-abstracting - extract only when pattern repeats 3+ times
- Keep methods focused and appropriately sized
- Extract magic numbers/strings to constants
- Follow existing patterns in the codebase before inventing new ones

### Testing
- Don't remove tests without understanding what they verify
- Test edge cases and failure modes
- Integration tests should reflect real-world usage

### Dependencies
- Check Gemfile/package.json before assuming availability
- Ask before adding new dependencies
- Remove unused dependencies when found

### Prohibited
- `instance_variable_set`, `define_singleton_method`
- Line numbers in documentation
- Generic `rescue` blocks
- Shorthand variable names in production code

## Frontend Guidelines

### Required Practices

| Requirement | Details |
|-------------|---------|
| Styling | Use TailwindCSS classes, never inline `style` attributes |
| Strings | All user-facing strings must be localized (I18n) |

### Stimulus Controllers
- Inherit from `ApplicationController` for error handling
- Use Stimulus values for configuration, not hardcoded constants
- Use `data-action` for event binding, not inline JS
- Prefer `targets` over DOM queries

### Turbo/Hotwire
- Use Turbo navigation (`Turbo.visit()`) over `window.location`
- Use `turbo_stream` responses for partial updates
- Set `data-turbo-frame` for scoped navigation

### HTML in JavaScript
- Avoid constructing HTML strings in JS
- Prefer: `<template>` elements, partials, or Turbo Stream responses

### Translation
```erb
<%# Views %>
<%= t('.key') %>

<%# Stimulus - pass via data attributes %>
data-controller-error-value="<%= t('.error_message') %>"
```

### CSS
- Prefer using TailwindCSS classes for styling
- Avoid creating CSS classes
- Avoid using inline style attributes

## Local Development

### Commands
- Always use `bin/rails` and `bin/rake` (never bare `rails` or `rake`)

## Performance & Observability

### Benchmarking
- Use `Benchmark` module, not `Time.now` differences
- `Benchmark.measure { }` for single blocks
- `Benchmark.bm { |x| x.report("name") { } }` for comparisons

### Database
- Check query plans with `EXPLAIN ANALYZE`
- Watch for N+1s in logs during development
- Use `includes`/`preload` for eager loading

