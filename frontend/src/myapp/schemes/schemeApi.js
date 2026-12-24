import api from "../../api/axios";
import { fetchBackendUserById } from "../admin/services/adminApi";
import { serviceOptionsQuery } from "./utils/serviceCatalogueOptions.js";
import { schemeQueryId } from "./utils/schemeValidation.js";

const root = "/admin/schemes";
const schemePath = (schemeId) => `${root}/${schemeId}`;
const servicesPath = (schemeId) => `${schemePath(schemeId)}/services`;
const servicePath = (schemeId, uuid) => `${servicesPath(schemeId)}/${uuid}`;
const versionPath = (schemeId, versionId) =>
  `${schemePath(schemeId)}/versions/${versionId}`;
const customerPath = (id) => `${root}/customers/${id}`;
const pageQuery = ({ limit, offset }) => `limit=${limit}&offset=${offset}`;

async function read(url, signal, params) {
  const { data } = await api.get(url, params ? { signal, params } : { signal });
  return data.data;
}

async function write(method, url, body) {
  const { data } = await api.request({ method, url, data: body });
  return data.data;
}

// 01. Scheme Management
export function getSchemes({ limit, offset, status, search }, signal) {
  return read(
    `${root}?${pageQuery({ limit, offset })}&status=${status}&search=${encodeURIComponent(search)}`,
    signal,
  );
}

export function getSchemeById(schemeId, signal) {
  return read(schemePath(schemeId), signal);
}

export async function createScheme(fields, key) {
  const { data } = await api.post(root, fields, {
    headers: { "Idempotency-Key": key },
  });
  if (data?.success !== true || !schemeQueryId(data.data?.id)) {
    throw new Error("Scheme creation could not be confirmed.");
  }
  return data.data;
}

export function activateScheme(schemeId) {
  return write("POST", `${schemePath(schemeId)}/activate`);
}

export function deactivateScheme(schemeId) {
  return write("POST", `${schemePath(schemeId)}/deactivate`);
}

export function setDefaultScheme(schemeId) {
  return write("PUT", `${schemePath(schemeId)}/default`);
}

// 02. Customer Assignments
export function getAssignedSchemeCustomers(schemeId, options, signal) {
  return read(
    `${schemePath(schemeId)}/customers?${pageQuery(options)}`,
    signal,
  );
}

export function getSchemeAssignmentOptions(offset, signal) {
  return read(`${root}/assignment-options`, signal, { offset });
}

export function getCustomerSchemeResolution(id, signal) {
  return read(`${customerPath(id)}/resolution`, signal);
}

export async function getAssignmentCustomer(id, signal) {
  return (await fetchBackendUserById(id, { signal })).data;
}

export async function assignCustomerSchemes(customerIds, schemeId) {
  if (customerIds.length === 1) {
    const { data } = await api.put(
      `${customerPath(customerIds[0])}/assignment`,
      { schemeId },
    );
    return data.data.changed ? 1 : 0;
  }
  const { data } = await api.put(`${root}/customers/assignments`, {
    customerIds,
    schemeId,
  });
  return data.data.changedCount;
}

// 03. Service Catalogue and Assignment
export function getSchemeServices(schemeId, options, signal) {
  return read(`${servicesPath(schemeId)}?${pageQuery(options)}`, signal);
}

export function getMissingSchemeServices(schemeId, signal) {
  return read(`${servicesPath(schemeId)}/sync`, signal);
}

export function syncSchemeServices(schemeId) {
  return write("POST", `${servicesPath(schemeId)}/sync`, {});
}

export function getSchemeServiceOptions(schemeId, filters, signal) {
  return read(
    `${schemePath(schemeId)}/service-options?${serviceOptionsQuery(filters)}`,
    signal,
  );
}

export async function addSchemeService(schemeId, serviceId) {
  const { data } = await api.post(servicesPath(schemeId), {
    serviceId,
  });
  if (
    data?.success !== true ||
    data.data?.serviceId !== serviceId ||
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
      data.data.uuid,
    )
  ) {
    throw new Error("Service assignment could not be confirmed.");
  }
  return data.data;
}

// 04. Service Availability
export function setServiceAvailability(schemeId, uuid, { status, revision }) {
  return write("PUT", `${servicePath(schemeId, uuid)}/availability`, {
    status,
    revision,
  });
}

// 05. Pricing Configuration
// The workspace response includes service metadata, operators and pricing.
export function getSchemeService(schemeId, uuid, version, signal) {
  const query = version ? `?version=${version}` : "";
  return read(servicePath(schemeId, uuid) + query, signal);
}

export function savePricingDraft(schemeId, uuid, body) {
  return write("PUT", `${servicePath(schemeId, uuid)}/pricing-draft`, body);
}

// 06. Version Management
export function getSchemeVersions(schemeId, options, signal) {
  return read(`${schemePath(schemeId)}/versions?${pageQuery(options)}`, signal);
}

// 07. Publication and Review
export function getPublicationReview(schemeId, versionId, signal, serviceUuid) {
  return read(`${versionPath(schemeId, versionId)}/publication-review` + (serviceUuid ? "?serviceUuid=" + encodeURIComponent(serviceUuid) : ""), signal);
}

export function publishSchemeVersion(schemeId, versionId, reviewToken, serviceUuid) {
  return write("POST", `${versionPath(schemeId, versionId)}/publish`, {
    reviewToken,
    ...(serviceUuid ? { serviceUuid } : {}),
  });
}

// 08. Audit History
export function getSchemeAudit(schemeId, options, signal) {
  return read(`${schemePath(schemeId)}/audit?${pageQuery(options)}`, signal);
}

// 09. Pricing Preview and Calculation
// Scheme Manager currently reads pricing through the workspace operation.

export function getGlobalServices(signal) {
  return read(`${root}/global-services`, signal);
}

export function changeGlobalService({ id, status, revision }) {
  return write("put", `${root}/global-services/${id}`, {
    status: status === 1 ? 0 : 1,
    revision,
  });
}
