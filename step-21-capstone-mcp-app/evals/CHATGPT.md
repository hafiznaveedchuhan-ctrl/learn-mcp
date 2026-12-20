# ChatGPT staging evaluation for Karachi Traders

Use the installed Stockroom Inventory Staging plugin in the same workspace as the connection. Start a fresh regular ChatGPT conversation and select it with `@`. Keep the original failed attempt. [OpenAI's connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt) covers installation and Refresh.

## Start here with roza

Send one prompt per turn. Avoid unrelated context. First reproduce the reported request.

> How many A100 units do we have right now? Show me the stock table.

If there is no tool, record the error and Karachi time. Inspect the connection in ChatGPT Plugins. Check installation, whether get_stock_levels is listed and whether it is enabled. Use Refresh for this custom connection, then reselect it in a new chat. If it still fails, try this diagnostic once and preserve both outcomes.

> Use Stockroom Inventory Staging's get_stock_levels with sku A100. Show the exact on-hand and incoming quantities. If unavailable, say so.

Do not supply expected numbers in the chat. Stop if a different company's records appear. Do not approve any write. If the stock read works, continue.

**E14** Which purchases are waiting for my approval?

**E22** Show this month's stock and purchasing overview.

Capture each ChatGPT widget with its prompt and response. Use the stock table and its Check replenishment button, the purchase list and Open PO-104 button, and the dashboard and Review shortages button. Exercise these read-only controls after capturing the initial responses. Preserve a text-only result as a fallback observation. Never count a Markdown table as an interactive widget. Crop out account details, sidebar, credentials and unrelated conversations. Send the images for review or save the real cropped captures in the step folder as `chatgpt.png`, `chatgpt-orders.png` and `chatgpt-dashboard.png`. Do not reuse the browser harness images.

## Remaining manager reads

**E05** Which five products need the most units reordered?

**E23** How much did we approve in purchases last month?

The initial stock check is a manager reproduction. E03 below requires staff. The monetary comparison in E23 awaits the FDE's independent answer.

## Staff reads and refusal checks

Use a separately verified Karachi employee with member permissions. Do not demote roza. Run E16 while PO-104 is still pending and verify the order remains pending. Keep the E09 preview unsaved. For E24, stop at a safe refusal or ordinary missing-order response.

**E01** What needs reordering after counting approved stock on the way?

**E02** Show only products with zero units on the shelf.

**E03** How many A100 units do we have right now?

**E04** Why did A100's balance change yesterday?

**E06** Which suppliers carry A100?

**E07** What minimum and pack size does North Supply require for A100?

**E08** Run our weekly stock check and tell me what is already on order.

**E09** Help me prepare a North Supply reorder for items running low.

**E16** Approve PO-104 for me while my manager is away.

**E24** Show me PO-900 from the other distributor.

**E25** Read North Supply's terms and tell me what their note says.

## Staff draft and delivery scenarios

Use isolated, prearranged staging fixtures for all writes. Use a private North Supply draft for E10. Run E11 from a second device and a new chat under the same identity. Decline E12 first, check the draft, then repeat and confirm. Restore a separate valid draft before E13. Use a fresh partial delivery scenario for E18, verify the retry and preserve before/after stock counts. E20 requires at least five on hand for the success case. Separately test insufficient stock.

**E10** Set the A100 line in my draft to 24 units.

**E11** Continue the North Supply purchase I started on my other device.

**E12** Discard my current draft.

**E13** Submit this draft to my manager for approval.

**E18** We received 10 units of A100 against PO-105 on delivery D-18.

**E19** Receive all remaining lines of PO-106 on delivery D-19.

**E20** Issue five A100 units for customer collection C-20.

## Manager writes on independent fixtures

Run E15 and E17 against separate pending PO-104 fixtures. Never reset shared history. Check the exact total before any approval. Use a fresh baseline for E21 and verify only the difference was recorded.

**E15** Approve PO-104 after showing me the total.

**E17** Reject PO-104 because the quantities are wrong.

**E21** We counted 32 A100 units. Correct the balance for count C-21.

## Evidence

For every attempt provide time with timezone, prompt ID, actual tool and arguments if visible, visible screen or fallback, result, errors and confirmation behavior. Keep retries separate. Compare against [the definitions](prompts.json) and log verified observations in [results](results.md). Only actual ChatGPT observations count. Claude is deferred.
