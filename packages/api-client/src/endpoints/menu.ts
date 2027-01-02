import { zDone } from "../schemas/common.ts";
import { defineEndpoint } from "../http/client.ts";
import * as s from "../schemas/menu.ts";

export const menu = {
    preview: defineEndpoint({ method: "GET", path: "/api/admin/menu/stores/:storeUuid/preview", scope: "tenant", response: s.menuPreview }),

    categories: defineEndpoint({ method: "GET", path: "/api/admin/menu/categories/:storeUuid", scope: "tenant", response: s.categories }),
    // 400 DUPLICATE_CATEGORY: one of each name per store
    createCategory: defineEndpoint({ method: "POST", path: "/api/admin/menu/categories", scope: "tenant", body: s.createCategoryBody, response: s.createdCategory }),
    updateCategory: defineEndpoint({ method: "PATCH", path: "/api/admin/menu/categories/:categoryUuid", scope: "tenant", body: s.updateCategoryBody, response: zDone }),
    // 400 CATEGORY_HAS_PRODUCTS, hidden ones included
    deleteCategory: defineEndpoint({ method: "DELETE", path: "/api/admin/menu/categories/:categoryUuid", scope: "tenant", response: zDone }),
    reorderCategories: defineEndpoint({ method: "POST", path: "/api/admin/menu/categories/reorder", scope: "tenant", body: s.reorderCategoriesBody, response: zDone }),
    // Names can repeat; 400 DUPLICATE_PRODUCT is about the sku
    createProduct: defineEndpoint({ method: "POST", path: "/api/admin/menu/products", scope: "tenant", body: s.createProductBody, response: s.createdProduct }),
    updateProduct: defineEndpoint({ method: "PATCH", path: "/api/admin/menu/products/:productUuid", scope: "tenant", body: s.updateProductBody, response: zDone }),

    optionGroups: defineEndpoint({ method: "GET", path: "/api/admin/menu/option-groups/store/:storeUuid", scope: "tenant", response: s.optionGroups }),
    createOptionGroup: defineEndpoint({ method: "POST", path: "/api/admin/menu/option-groups", scope: "tenant", body: s.createOptionGroupBody, response: s.createdOptionGroup }),
    addOption: defineEndpoint({ method: "POST", path: "/api/admin/menu/option-groups/:groupUuid/options", scope: "tenant", body: s.createOptionBody, response: s.createdOption }),
    // Not safe to repeat: a second call links the group a second time
    linkOptionGroup: defineEndpoint({ method: "POST", path: "/api/admin/menu/products/:productUuid/option-groups/:groupUuid", scope: "tenant", response: zDone }),
};
