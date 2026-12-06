import { describe, expect, it } from "vitest";
import { mssqlConfig } from "../src/mssql.js";

// How a SQL Server URL becomes the driver's settings (without a server).
describe("mssqlConfig", () => {
  it("SQL Server authentication, a named instance, encryption", () => {
    const c = mssqlConfig(new URL("mssql://devbi:p%40ss@db.example/Sales?instance=SQLEXPRESS&encrypt=true"));
    expect(c).toMatchObject({ server: "db.example", user: "devbi", password: "p@ss", database: "Sales", options: { encrypt: true, instanceName: "SQLEXPRESS" } });
    expect(c).not.toHaveProperty("port");
    expect(c).not.toHaveProperty("domain");
  });

  it("domain=: a Windows account by NTLM (its user name and password)", () => {
    const c = mssqlConfig(new URL("mssql://taro:secret@db.example:1433/ReportServer?domain=CORP"));
    expect(c).toMatchObject({ server: "db.example", port: 1433, user: "taro", password: "secret", domain: "CORP", database: "ReportServer" });
  });
});
