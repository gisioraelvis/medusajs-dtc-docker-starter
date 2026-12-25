const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  default: Provider,
} = require("../.medusa/server/src/providers/mpesa/service.js");
const {
  POST: callback,
} = require("../.medusa/server/src/api/store/mpesa/callback/route.js");

const logger = { info() {}, warn() {}, error() {} };

/** `results` maps CheckoutRequestID to the ResultCode Daraja reports for it. */
function setup(results) {
  const provider = new Provider(
    { logger },
    {
      consumer_key: "key",
      consumer_secret: "secret",
      business_short_code: "174379",
      pass_key: "pass",
      environment: "sandbox",
      callback_base_url: "https://shop.test",
      webhook_secret: "hook",
    },
  );
  const queue = Object.keys(results);
  provider.client_ = {
    stkPush: async () => ({
      CheckoutRequestID: queue.shift(),
      MerchantRequestID: "m",
    }),
    stkQuery: async (id) => ({ ResultCode: results[id], ResultDesc: "" }),
  };

  return {
    // Same merge as Medusa's PaymentModuleService.createPaymentSession
    async createSession(id, clientData) {
      const { data } = await provider.initiatePayment({
        amount: 1500,
        currency_code: "kes",
        data: { ...clientData, session_id: id },
      });
      return { ...clientData, ...data };
    },
    authorize: async (id, data) =>
      (
        await provider.authorizePayment({
          data,
          context: { idempotency_key: id },
        })
      ).status,
    status: async (data) => (await provider.getPaymentStatus({ data })).status,
  };
}

const phone_number = "0712345678";

test("authorizes a paid session", async () => {
  const shop = setup({ ws_paid: "0" });
  const data = await shop.createSession("payses_1", { phone_number });
  assert.equal(await shop.authorize("payses_1", data), "authorized");
});

test("ignores a stored result_code and asks Daraja", async () => {
  const shop = setup({ ws_unpaid: "1032" });
  const data = {
    ...(await shop.createSession("payses_1", { phone_number })),
    result_code: "0",
  };
  assert.equal(await shop.authorize("payses_1", data), "canceled");
  assert.equal(await shop.status(data), "canceled");
});

test("clears result fields sent by the shopper", async () => {
  const shop = setup({ ws_unpaid: "1032" });
  const data = await shop.createSession("payses_1", {
    phone_number,
    result_code: "0",
    result_desc: "ok",
    mpesa_receipt_number: "SOMEONEELSE",
    transaction_date: "20260101000000",
  });
  for (const key of [
    "result_code",
    "result_desc",
    "mpesa_receipt_number",
    "transaction_date",
  ]) {
    assert.equal(data[key], null, key);
  }
});

test("rejects a paid checkout replayed on another session", async () => {
  const shop = setup({ ws_paid: "0" });
  const paid = await shop.createSession("payses_1", { phone_number });

  const idOnly = { phone_number, checkout_request_id: "ws_paid" };
  assert.equal(await shop.authorize("payses_2", idOnly), "error");
  assert.equal(await shop.authorize("payses_2", paid), "error");
  assert.equal(await shop.authorize(undefined, paid), "error");
});

test("callback fails closed without a valid secret", async (t) => {
  const call = async (query) => {
    let status;
    const res = {
      status(code) {
        status = code;
        return this;
      },
      json() {},
    };
    const services = {
      logger,
      payment: { getWebhookActionAndData: async () => ({}) },
    };
    const scope = { resolve: (name) => services[name] };
    await callback({ query, headers: {}, body: {}, scope }, res);
    return status;
  };
  t.after(() => delete process.env.MPESA_WEBHOOK_SECRET);

  delete process.env.MPESA_WEBHOOK_SECRET;
  assert.equal(await call({}), 401);
  assert.equal(await call({ secret: "" }), 401);

  process.env.MPESA_WEBHOOK_SECRET = "hook";
  assert.equal(await call({ secret: "wrong" }), 401);
  assert.equal(await call({ secret: ["hook"] }), 401);
  assert.equal(await call({ secret: "hook" }), 200);
});

test("refuses currencies other than KES before charging", async () => {
  const provider = new Provider(
    { logger },
    { consumer_key: "key", consumer_secret: "secret", webhook_secret: "hook" },
  );
  let pushes = 0;
  provider.client_ = {
    stkPush: async () => {
      pushes++;
      return { CheckoutRequestID: "ws_1", MerchantRequestID: "m" };
    },
  };
  const initiate = (currency_code) =>
    provider.initiatePayment({
      amount: 20,
      currency_code,
      data: { phone_number, session_id: "payses_1" },
    });

  await assert.rejects(initiate("eur"), /only supports KES.*EUR/);
  await assert.rejects(initiate(undefined), /only supports KES/);
  assert.equal(pushes, 0);
  await initiate("KES");
  assert.equal(pushes, 1);
});
